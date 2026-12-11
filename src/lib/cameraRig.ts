import { MathUtils, PerspectiveCamera, Spherical, Vector3 } from 'three'
import type { OrbitControls } from 'three/examples/jsm/Addons.js'

/** Writes the point to follow into `out`; return false to hold still this frame */
export type FollowFn = (out: Vector3) => boolean

export type CameraMoveOptions = {
  /** Camera distance to the target at the end of the move */
  distance?: number
  /** Polar angle (0 = straight down) to settle on; keeps the current one if omitted */
  polar?: number
  /** Seconds */
  duration?: number
}

const easeInOutCubic = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2

const offset = new Vector3()
const spherical = new Spherical()
const goal = new Vector3()
const followPoint = new Vector3()

/**
 * Eases the OrbitControls target and the camera distance between "looking at
 * the island" and "looking at a Skybud", every frame, so a moving Skybud can
 * be followed smoothly. The user keeps orbiting freely: only the target, the
 * zoom and (optionally) the height angle are animated, never the azimuth.
 */
export class CameraRig {
  private follow: FollowFn | null = null
  private fixedGoal = new Vector3()

  private active = false
  private elapsed = 0
  private duration = 1
  private startTarget = new Vector3()
  private startDistance = 1
  private goalDistance: number | null = null
  private startPolar = 0
  private goalPolar: number | null = null
  private resolve: (() => void) | null = null

  constructor(
    private camera: PerspectiveCamera,
    private controls: OrbitControls
  ) {}

  /** Glide to an object and keep it as the target while it moves */
  followTarget(follow: FollowFn, options: CameraMoveOptions = {}) {
    this.follow = follow
    return this.start(options)
  }

  /** Glide to a fixed point and stop following anything */
  moveTo(target: Vector3, options: CameraMoveOptions = {}) {
    this.follow = null
    this.fixedGoal.copy(target)
    return this.start(options)
  }

  get isMoving() {
    return this.active
  }

  private start(options: CameraMoveOptions) {
    // A newer move replaces the one in progress: settle its promise
    this.resolve?.()

    offset.copy(this.camera.position).sub(this.controls.target)
    spherical.setFromVector3(offset)

    this.startTarget.copy(this.controls.target)
    this.startDistance = Math.max(spherical.radius, 1e-3)
    this.startPolar = spherical.phi
    this.goalDistance = options.distance ?? null
    this.goalPolar = options.polar ?? null
    this.duration = options.duration ?? 1.4
    this.elapsed = 0
    this.active = true

    return new Promise<void>((resolve) => {
      this.resolve = resolve
    })
  }

  /** Call once per frame, after the followed object moved and after controls.update */
  update(delta: number) {
    if (!this.active && !this.follow) return

    const target = this.controls.target
    let hasGoal = true
    if (this.follow) {
      hasGoal = this.follow(followPoint)
      if (hasGoal) goal.copy(followPoint)
    } else {
      goal.copy(this.fixedGoal)
    }

    if (this.active) {
      this.elapsed += delta
      const t = Math.min(1, this.elapsed / this.duration)
      const e = easeInOutCubic(t)

      // Where the user is looking from (after their own orbiting this frame)
      offset.copy(this.camera.position).sub(target)
      spherical.setFromVector3(offset)

      if (hasGoal) target.lerpVectors(this.startTarget, goal, e)

      if (this.goalDistance !== null) {
        // Interpolate the zoom in log space: equal time for each doubling of
        // distance, so a long zoom-out doesn't rush at the start
        spherical.radius = Math.exp(
          MathUtils.lerp(
            Math.log(this.startDistance),
            Math.log(this.goalDistance),
            e
          )
        )
      }
      if (this.goalPolar !== null) {
        spherical.phi = MathUtils.lerp(this.startPolar, this.goalPolar, e)
      }
      spherical.makeSafe()
      this.camera.position.copy(target).add(offset.setFromSpherical(spherical))

      if (t >= 1) {
        this.active = false
        this.resolve?.()
        this.resolve = null
      }
    } else if (this.follow && hasGoal) {
      // Arrived: carry the camera along with the followed object
      offset.copy(goal).sub(target)
      target.add(offset)
      this.camera.position.add(offset)
    }

    this.camera.updateMatrixWorld()
  }
}
