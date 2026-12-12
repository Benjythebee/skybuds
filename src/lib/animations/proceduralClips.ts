import {
  AnimationClip,
  AnimationMixer,
  Bone,
  Euler,
  KeyframeTrack,
  MathUtils,
  Object3D,
  Quaternion,
  QuaternionKeyframeTrack,
  Vector3,
  VectorKeyframeTrack
} from 'three'
import { SkeletonUtils } from 'three/examples/jsm/Addons.js'

/**
 * Animation clips built in code instead of in Blender.
 *
 * A clip is a function of time returning small rotations (degrees, in each
 * bone's own axes) applied on top of a base pose, plus an optional hips
 * offset. The function is sampled at a fixed rate into ordinary keyframe
 * tracks, so the result plays through the AnimationManager like the clips
 * from Character.glb.
 *
 * Bone axes in Character.glb (each bone's +Y runs along the bone):
 * - legs: +X on upper_leg swings the thigh backward, -X forward; +X on
 *   lower_leg bends the knee.
 * - spine/chest/neck/head: +X leans forward, +Y turns left, +Z tilts.
 * - arms: Z swings the arm forward (negative on the left arm, positive on
 *   the right), on upper_arm at the shoulder and on lower_arm at the elbow.
 *   The Idle base pose is not symmetric (a slight twist), so mirrored numbers
 *   don't give mirrored arms for big poses. For those, solve each arm
 *   numerically against target hand/elbow positions (see Lounging), or tune
 *   live with AnimationManager.rebuildProceduralClip.
 * - Bone names are as three.js sees them: dots are dropped (upper_leg.L -> upper_legL).
 */

/** Degrees around the bone's local X, Y, Z */
export type BoneRotation = [x: number, y: number, z: number]

export type PoseDelta = {
  rotations?: Record<string, BoneRotation>
  /** Added to the base pose's hips position (armature units: the hips rest at y=0.85) */
  hips?: [x: number, y: number, z: number]
  /** Replaces the base pose's hips height instead of adding to it */
  hipsY?: number
}

export type ProceduralClipDefinition = {
  /** Clip name: must match a CharacterState value to be played */
  name: string
  duration: number
  /** Clip from Character.glb to take the base pose from (its first frame), else the rest pose */
  base?: string
  /** Time in the base clip to sample */
  baseTime?: number
  /** Bones whose base rotation is the rest pose even when `base` is set (e.g. legs) */
  restBones?: string[]
  fps?: number
  /** false: plays once and holds its last frame (default: loops) */
  loop?: boolean
  /** t in seconds, phase in [0, 1) */
  pose: (t: number, phase: number) => PoseDelta
}

type BasePose = Map<string, { quaternion: Quaternion; position: Vector3 }>

const isFinger = (name: string) => /thumb|index|middle|ring|little/.test(name)

/** Bone transforms of `root` at `time` in `clip` (or the rest pose) */
function samplePose(root: Object3D, clip?: AnimationClip, time = 0): BasePose {
  const pose: BasePose = new Map()
  const copy = SkeletonUtils.clone(root)
  if (clip) {
    const mixer = new AnimationMixer(copy)
    mixer.clipAction(clip).play()
    mixer.setTime(time)
  }
  copy.traverse((child) => {
    if (!(child as Bone).isBone) return
    pose.set(child.name, {
      quaternion: child.quaternion.clone(),
      position: child.position.clone()
    })
  })
  return pose
}

const _euler = new Euler()
const _delta = new Quaternion()
const _q = new Quaternion()

/** Samples a procedural definition into an AnimationClip for the given skeleton */
export function buildProceduralClip(
  definition: ProceduralClipDefinition,
  root: Object3D,
  clips: AnimationClip[]
): AnimationClip {
  const baseClip = definition.base
    ? clips.find((c) => c.name.toLowerCase() === definition.base!.toLowerCase())
    : undefined
  const rest = samplePose(root)
  const base = baseClip ? samplePose(root, baseClip, definition.baseTime ?? 0) : rest
  for (const name of definition.restBones ?? []) {
    const r = rest.get(name)
    if (r) base.set(name, r)
  }

  const fps = definition.fps ?? 30
  const frames = Math.max(2, Math.round(definition.duration * fps) + 1)
  const times = new Float32Array(frames)
  const bones = [...base.keys()].filter((name) => !isFinger(name))
  const rotationValues = new Map(bones.map((name) => [name, new Float32Array(frames * 4)]))
  const hipsValues = new Float32Array(frames * 3)
  const hipsBase = base.get('hips')?.position ?? new Vector3()

  const loops = definition.loop !== false
  for (let i = 0; i < frames; i++) {
    // The last frame of a looping clip equals the first so it wraps seamlessly
    const t = (i / (frames - 1)) * definition.duration
    const wrap = loops && i === frames - 1
    times[i] = t
    const delta = definition.pose(wrap ? 0 : t, wrap ? 0 : t / definition.duration)

    for (const name of bones) {
      _q.copy(base.get(name)!.quaternion)
      const r = delta.rotations?.[name]
      if (r) {
        _euler.set(MathUtils.degToRad(r[0]), MathUtils.degToRad(r[1]), MathUtils.degToRad(r[2]), 'XYZ')
        _q.multiply(_delta.setFromEuler(_euler))
      }
      _q.toArray(rotationValues.get(name)!, i * 4)
    }
    const offset = delta.hips ?? [0, 0, 0]
    hipsValues[i * 3] = hipsBase.x + offset[0]
    hipsValues[i * 3 + 1] = (delta.hipsY ?? hipsBase.y) + offset[1]
    hipsValues[i * 3 + 2] = hipsBase.z + offset[2]
  }

  const tracks: KeyframeTrack[] = bones.map(
    (name) => new QuaternionKeyframeTrack(`${name}.quaternion`, times, rotationValues.get(name)!)
  )
  tracks.push(new VectorKeyframeTrack('hips.position', times, hipsValues))
  return new AnimationClip(definition.name, definition.duration, tracks)
}

const wave = (phase: number, cycles = 1, offset = 0) => Math.sin((phase * cycles + offset) * Math.PI * 2)

/** Eased value between keyframes [time, value] (smoothstep, held before the first and after the last) */
const curve = (t: number, keys: [number, number][]) => {
  if (t <= keys[0][0]) return keys[0][1]
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1] = keys[i]
    if (t <= t1) {
      const [t0, v0] = keys[i - 1]
      const u = (t - t0) / (t1 - t0)
      return v0 + (v1 - v0) * u * u * (3 - 2 * u)
    }
  }
  return keys[keys.length - 1][1]
}

/** A short bump around `center` (0 outside [center - width, center + width]) */
const bump = (x: number, center: number, width: number) => {
  const d = Math.abs(x - center) / width
  return d >= 1 ? 0 : 0.5 + 0.5 * Math.cos(d * Math.PI)
}

const LEGS = ['upper_legL', 'lower_legL', 'footL', 'toesL', 'upper_legR', 'lower_legR', 'footR', 'toesR']

/**
 * Sitting on a bench or chair: thighs forward, lower legs hanging and
 * swinging a little, hands resting on the knees, gentle breathing.
 * The hips sit at y = SEATED_HIPS_Y; Walker places the character so the
 * seat lines up (see SEAT_HEIGHT).
 */
export const SEATED_HIPS_Y = 0.45
/** Height of the seat (under the bottom) above the character's origin, in armature units */
export const SEAT_HEIGHT = 0.38

/** Phase (0-1) of the Fishing clip where the bobber gets a nibble */
export const FISHING_NIBBLE = 0.62
/** Time in FishingCast when the line is let go */
export const FISHING_CAST_RELEASE = 0.95

/**
 * Both hands on the rod held out in front (the rod is in the right hand).
 * `raise` lifts the right arm further (degrees: positive = up/back over the
 * shoulder for the cast, negative = dipped); `wave` 0-1 swings the free left
 * arm up in triumph.
 */
const fishingArms = (raise: number, wave: number): Record<string, BoneRotation> => ({
  upper_armR: [0, 0, 38 + raise],
  lower_armR: [0, 0, 55 - raise * 0.35],
  handR: [0, 0, 0],
  upper_armL: [-wave * 40, 0, -32 - wave * 80],
  lower_armL: [0, 0, -70 + wave * 50]
})

export const PROCEDURAL_CLIPS: ProceduralClipDefinition[] = [
  {
    name: 'SittingChair',
    duration: 4,
    base: 'Idle',
    restBones: LEGS,
    pose: (_t, p) => {
      const swingL = wave(p, 2) * 9
      const swingR = wave(p, 2, 0.5) * 9
      const breathe = wave(p, 2)
      return {
        hipsY: SEATED_HIPS_Y,
        rotations: {
          hips: [-4, 0, 0],
          upper_legL: [-88, 0, -4],
          upper_legR: [-88, 0, 4],
          lower_legL: [78 + swingL, 0, 0],
          lower_legR: [78 + swingR, 0, 0],
          footL: [10, 0, 0],
          footR: [10, 0, 0],
          spine: [6 + breathe * 1, 0, 0],
          chest: [2 + breathe * 1.5, 0, 0],
          neck: [-4, wave(p, 1) * 6, 0],
          head: [-2, wave(p, 1, 0.1) * 6, wave(p, 1) * 2],
          // Hands resting on the thighs
          upper_armL: [0, 0, -24],
          upper_armR: [0, 0, 24],
          lower_armL: [0, 0, -22],
          lower_armR: [0, 0, 22]
        }
      }
    }
  },
  {
    // Lying back on the swimming chair, hands behind the head, one foot tapping
    name: 'Lounging',
    duration: 6,
    base: 'Idle',
    restBones: LEGS,
    pose: (_t, p) => {
      const breathe = wave(p, 2)
      const tap = Math.max(0, wave(p, 3)) * 12
      return {
        // Lower than sitting upright: the bottom sinks into the reclined seat
        hipsY: SEATED_HIPS_Y - 0.09,
        rotations: {
          hips: [-6, 0, 0],
          upper_legL: [-84, 0, -3],
          upper_legR: [-80, 0, 6],
          lower_legL: [6, 0, 0],
          lower_legR: [12, 0, 0],
          footL: [-10 - tap, 0, 0],
          footR: [-14, 0, 0],
          spine: [-34 + breathe, 0, 0],
          chest: [-12 + breathe * 1.5, 0, 0],
          neck: [22, wave(p, 1) * 4, 0],
          head: [14, 0, wave(p, 1, 0.25) * 4],
          // Hands behind the head, elbows out (solved against target hand and
          // elbow positions: the Idle base isn't symmetric, hence the odd numbers)
          upper_armL: [-150, 75, -75],
          upper_armR: [0, 60, 120],
          lower_armL: [0, 0, 105],
          lower_armR: [0, 0, 45]
        }
      }
    }
  },
  {
    // Standing at the shore holding the rod out, waiting; a nibble at NIBBLE
    name: 'Fishing',
    duration: 6,
    base: 'Idle',
    pose: (_t, p) => {
      const sway = wave(p, 1)
      const nibble = bump(p, FISHING_NIBBLE, 0.04)
      return {
        rotations: {
          hips: [0, sway * 2, 0],
          spine: [4, sway * 2, 0],
          chest: [2 + wave(p, 2), 0, 0],
          neck: [10 + nibble * 6, -sway * 3, 0],
          head: [6, 0, sway * 3],
          ...fishingArms(-nibble * 10, 0)
        }
      }
    }
  },
  {
    // Rod back over the shoulder, then a flick forward; the line flies out at FISHING_CAST_RELEASE
    name: 'FishingCast',
    duration: 1.6,
    base: 'Idle',
    loop: false,
    pose: (t) => {
      const raise = curve(t, [[0, 0], [0.55, 75], [0.75, 80], [1.0, -15], [1.6, 0]])
      const lean = curve(t, [[0, 0], [0.6, -8], [0.95, 10], [1.6, 0]])
      return {
        rotations: {
          spine: [4 + lean, curve(t, [[0, 0], [0.6, -12], [1.0, 6], [1.6, 0]]), 0],
          chest: [2 + lean * 0.5, 0, 0],
          neck: [10, 0, 0],
          head: [4, 0, 0],
          ...fishingArms(raise, 0)
        }
      }
    }
  },
  {
    // A tug and the rod swings up with the catch, then a proud look
    name: 'FishingCatch',
    duration: 2.4,
    base: 'Idle',
    loop: false,
    pose: (t) => {
      const raise = curve(t, [[0, 0], [0.15, -12], [0.55, 70], [1.0, 60], [2.4, 55]])
      const lean = curve(t, [[0, 0], [0.15, 6], [0.55, -10], [1.2, -4], [2.4, -2]])
      return {
        rotations: {
          spine: [4 + lean, 0, 0],
          chest: [2, 0, 0],
          neck: [curve(t, [[0, 10], [0.6, -10], [1.4, -14], [2.4, -10]]), 0, 0],
          head: [0, curve(t, [[1.2, 0], [1.6, 10], [2.4, 6]]), 0],
          ...fishingArms(raise, curve(t, [[0.6, 0], [1.2, 1]]))
        }
      }
    }
  },
  {
    // Looking out from the lighthouse gallery: binoculars to the eyes (the
    // Binoculars prop follows the head), slowly scanning the horizon. The
    // scan turns the spine and chest, so the head and arms move together
    // and the hands stay on the binoculars.
    name: 'Binoculars',
    duration: 10,
    base: 'Idle',
    pose: (_t, p) => {
      const scan = wave(p, 1)
      const pause = bump(p, 0.55, 0.08)
      return {
        rotations: {
          hips: [0, scan * 6, 0],
          spine: [2 + pause * 4, scan * 14, 0],
          chest: [wave(p, 4) * 0.8, scan * 10, 0],
          neck: [-4 + pause * 6, 0, 0],
          head: [-3, 0, wave(p, 2, 0.25) * 2],
          // Hands on the barrels (solved against the barrel positions:
          // the Idle base isn't symmetric, hence the odd numbers)
          upper_armL: [-4, 154, 125],
          lower_armL: [-12, 0, 65],
          upper_armR: [162, -8, 63],
          lower_armR: [101, 0, -94]
        }
      }
    }
  }
]
