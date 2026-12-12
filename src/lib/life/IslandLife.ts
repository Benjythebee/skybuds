import { Box3, Mesh, MeshStandardMaterial, Raycaster, Vector2, Vector3 } from 'three'
import { CharacterState, Walker } from '../Walker'
import { FISHING_NIBBLE } from '../animations/proceduralClips'
import type { World } from '../World'
import type { Weather } from '../atmosphere/Weather'
import { Confetti } from '../atmosphere/Confetti'
import { PartyHat } from '../wearables/PartyHat'
import { FishingRod } from '../wearables/FishingRod'
import { Binoculars } from '../wearables/Binoculars'

/**
 * A place one Skybud can occupy (a seat by the fire, a dry spot under a tree).
 * `position` is on the ground where it walks to; with `seat` (the top of a
 * bench or chair) it then hops up and sits there instead of on the ground,
 * in `pose` (default SITTING_CHAIR). Fishing spots have `water`, where the
 * bobber lands.
 */
type Spot = {
  position: Vector3
  facing: Vector3
  taken: Walker | null
  seat?: Vector3
  pose?: CharacterState
  water?: Vector3
}

type Activity =
  | { kind: 'campfire'; spot: Spot }
  | { kind: 'shelter'; spot: Spot }
  /** Taking a break on the bench or the swimming chair by day; timeLeft counts once seated */
  | { kind: 'rest'; spot: Spot; timeLeft: number }
  /** At the shore with a rod: cast, wait for a bite, reel in, again until timeLeft runs out */
  | { kind: 'fishing'; spot: Spot; timeLeft: number; stage: 'walk' | 'cast' | 'wait' | 'catch'; timer: number }
  | { kind: 'party-host' }
  | { kind: 'party-guest' }
  /**
   * Up the lighthouse: in through the door (out of sight while climbing),
   * out on the gallery to look out with binoculars `looks` times (strolling
   * round between looks), then back down and out of the door
   */
  | {
      kind: 'lighthouse'
      stage: 'walk' | 'enter' | 'climb' | 'stroll' | 'look' | 'leave' | 'descend' | 'exit'
      timer: number
      /** Where on the gallery (radians around the tower, 0 = +Z) */
      angle: number
      looks: number
    }

/** The lighthouse's door and gallery, measured from its mesh on load */
type Lighthouse = {
  center: Vector3
  /** In the doorway, where a Skybud goes out of sight */
  door: Vector3
  /** On the step around the base of the tower, in front of the door */
  step: Vector3
  /** On the ground in front of the step */
  outside: Vector3
  /** Height of the gallery floor */
  floorY: number
  /** Just outside the lamp room, where a Skybud comes out onto the gallery */
  innerRadius: number
  /** By the railing, where it looks out from */
  outerRadius: number
}

type Party = {
  host: Walker
  guests: Set<Walker>
  arrived: Set<Walker>
  phase: 'gather' | 'celebrate'
  timer: number
}

type RestPlace = 'bench' | 'lounger' | 'picnic'

const TICK = 0.25
/** Body clearance kept around props when placing spots */
const CLEARANCE = 0.05

const pick = <T>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)]
const shuffle = <T>(list: T[]) => {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[list[i], list[j]] = [list[j], list[i]]
  }
  return list
}

const FIRESIDE_CHATTER = ['So cozy', 'Mmm, marshmallows', 'Nice fire!', 'Look at the stars', 'Tell me a story']
const RAIN_JOY = ['Splish splash!', 'I love rain!', 'Wheee!', 'Puddles!']
const SNOW_JOY = ['Snow!', 'Brrr!', 'Caught one!', '❄']
const STAR_WOW = ['Ooh!', 'Make a wish!', 'Did you see that?', 'Wow!']
const FISH_CAUGHT = ['Caught one!', 'A big one!', 'Fish!', '🐟', 'Dinner!']
const FISH_MISSED = ['It got away...', 'Aww', 'Next time!']
const LOOKOUT_WOW = ['Land ho!', 'I can see the whole island!', 'Is that a whale?', 'So high up!', 'What a view!', 'I see you!']
const BIRTHDAY_WISHES = ['Happy birthday!', 'Hip hip hooray!', 'Happy mintday!', '🎉', 'Cake time!']

/**
 * The Skybuds' daily life: gathering at the campfire at night, running for
 * cover when it rains, looking up at shooting stars and the passing airship,
 * and throwing parties on mint anniversaries.
 *
 * Walkers only know how to walk to a point and hold a pose (Walker.goTo /
 * holdPose); this class decides who does what, a few times a second.
 */
export class IslandLife {
  readonly confetti = new Confetti()
  private activities = new Map<Walker, Activity>()
  private campfireSeats: Spot[] = []
  /** On the bench and the stools by the fire: taken first */
  private fireSeats: Spot[] = []
  /** The swimming chairs, for lounging in the sun */
  private loungers: Spot[] = []
  /** On the picnic blanket (sitting on the ground) */
  private picnicSpots: Spot[] = []
  /** On the beach, facing the water */
  private fishingSpots: Spot[] = []
  private fishingTimer = 20
  private lighthouse: Lighthouse | null = null
  private lighthouseTimer = 40 + Math.random() * 40
  private shelterSpots: Spot[] = []
  private campfireCenter: Vector3 | null = null
  private spotsReady = false
  /** Inside a prop's footprint (set up with the spots) */
  private blocked: (p: Vector3) => boolean = () => false
  private timer = 0
  private night = false
  private raining = false
  private refillTimer = 0
  private restTimer = 10
  /** Walkers that couldn't reach a spot: they don't try again this night / shower */
  private gaveUp = new Set<Walker>()
  private rainLovers = new Set<Walker>()
  private airshipWavers = new Set<Walker>()
  private party: Party | null = null
  private partyCooldown = 12
  private birthdayCheck = 0
  /** Token ids (or walker ids for unminted ones) celebrating whatever the date */
  readonly forcedBirthdays = new Set<number>()

  constructor(
    private world: World,
    private weather: Weather
  ) {
    world.scene.add(this.confetti.points)
  }

  /** Seats around the fire and dry spots under trees, computed once the island is loaded */
  private setupSpots() {
    const world = this.world
    if (!world.island || !world.baseMesh) return
    const solids: { mesh: Mesh; box: Box3 }[] = []
    const vegetation: { mesh: Mesh; box: Box3; center: Vector3 }[] = []
    let fire: Box3 | null = null
    let bench: Mesh | null = null
    const loungers: Mesh[] = []
    const stools: Mesh[] = []
    let blanket: Mesh | null = null
    let tower: Mesh | null = null
    for (const mesh of world.meshesExcludingIsland) {
      if (/^M_Light_House/.test(mesh.name)) tower = mesh
      if (mesh.name === 'M_Bench') bench = mesh
      if (/^M_Swimming/.test(mesh.name)) loungers.push(mesh)
      if (/^M_Stool/.test(mesh.name)) stools.push(mesh)
      // Flat on the ground: sat on, not in the way
      if (mesh.name === 'M_Picnic_Blanket') {
        blanket = mesh
        continue
      }
      const box = new Box3().setFromObject(mesh)
      if (/^M_(Tree|Bamboo|Umbrella)/.test(mesh.name)) {
        vegetation.push({ mesh, box, center: box.getCenter(new Vector3()) })
      } else {
        if (mesh.name.startsWith('M_Fire_Wood')) fire = box
        solids.push({ mesh, box: box.clone().expandByScalar(CLEARANCE) })
      }
    }
    const blocked = (p: Vector3, skip?: Mesh) => {
      const inside = ({ mesh, box: b }: (typeof solids)[number]) =>
        mesh !== skip && p.x > b.min.x && p.x < b.max.x && p.z > b.min.z && p.z < b.max.z
      if (solids.some(inside)) return true
      // Trunks (and the umbrella pole) are in the middle of their bounds
      return vegetation.some((v) => v.mesh !== skip && Math.hypot(p.x - v.center.x, p.z - v.center.z) < 0.09)
    }
    this.blocked = (p: Vector3) => blocked(p)
    const onGround = (p: Vector3) => {
      const y = world.getGroundHeight(p.x, p.z)
      if (y === null) return false
      p.y = y
      return true
    }
    const spaced = (spots: Spot[], p: Vector3, gap: number) =>
      spots.every((s) => Math.hypot(s.position.x - p.x, s.position.z - p.z) >= gap)

    if (fire) {
      const center = fire.getCenter(new Vector3())
      this.campfireCenter = center
      // Two rows around the fire, wherever the rocks and the bench leave room
      for (const radius of [0.34, 0.52]) {
        for (let i = 0; i < 20; i++) {
          const a = (i / 20) * Math.PI * 2 + radius * 3
          const p = new Vector3(center.x + Math.cos(a) * radius, 0, center.z + Math.sin(a) * radius)
          if (!onGround(p) || blocked(p) || !spaced(this.campfireSeats, p, 0.16)) continue
          this.campfireSeats.push({ position: p, facing: center, taken: null })
        }
      }
      if (bench) this.fireSeats = this.seatsOnBench(bench, center, onGround)
      for (const stool of stools) {
        const spot = this.seatOnStool(stool, center, onGround)
        if (spot) this.fireSeats.push(spot)
      }
    }

    for (const v of vegetation) {
      const half = Math.max(v.box.max.x - v.box.min.x, v.box.max.z - v.box.min.z) / 2
      const radius = Math.max(0.11, half * 0.62)
      const start = Math.random() * Math.PI * 2
      for (let i = 0; i < 6; i++) {
        const a = start + (i / 6) * Math.PI * 2
        const p = new Vector3(v.center.x + Math.cos(a) * radius, 0, v.center.z + Math.sin(a) * radius)
        if (!onGround(p) || blocked(p, v.mesh) || !spaced(this.shelterSpots, p, 0.14)) continue
        // Look out at the rain, away from the trunk
        const facing = p.clone().multiplyScalar(2).sub(v.center)
        this.shelterSpots.push({ position: p, facing, taken: null })
      }
    }

    for (const lounger of loungers) {
      const spot = this.loungerSpot(lounger, onGround, blocked)
      if (spot) this.loungers.push(spot)
    }
    if (blanket) this.picnicSpots = this.spotsOnBlanket(blanket, onGround)
    this.fishingSpots = this.findFishingSpots(onGround, blocked)
    if (tower) this.lighthouse = this.measureLighthouse(tower, onGround, blocked)
    this.spotsReady = true
  }

  /**
   * Finds the lighthouse door (the deepest recess in the wall around the
   * base) and the gallery (its floor, the lamp room wall and the railing)
   * with raycasts against the tower's mesh
   */
  private measureLighthouse(
    tower: Mesh,
    onGround: (p: Vector3) => boolean,
    blocked: (p: Vector3, skip?: Mesh) => boolean
  ): Lighthouse | null {
    const box = new Box3().setFromObject(tower)
    const center = box.getCenter(new Vector3()).setY(0)
    const ray = new Raycaster()
    const origin = new Vector3()
    const direction = new Vector3()
    const hitDistance = () => ray.intersectObject(tower, false)[0]?.distance ?? null
    const around = (a: number, r: number, y: number) =>
      new Vector3(center.x + Math.sin(a) * r, y, center.z + Math.cos(a) * r)

    // Wall radius all around, at door height
    const STEPS = 72
    const FAR = 2
    const radii: number[] = []
    for (let i = 0; i < STEPS; i++) {
      const a = (i / STEPS) * Math.PI * 2
      ray.set(around(a, FAR, box.min.y + 0.15), direction.set(-Math.sin(a), 0, -Math.cos(a)))
      const d = hitDistance()
      radii.push(d === null ? Infinity : FAR - d)
    }
    const wall = [...radii].sort((a, b) => a - b)[Math.floor(STEPS / 2)]
    // The door: the angles well inside the wall, averaged
    let sx = 0
    let sz = 0
    let doorRadius = Infinity
    radii.forEach((r, i) => {
      if (r > wall - 0.02) return
      const a = (i / STEPS) * Math.PI * 2
      sx += Math.sin(a)
      sz += Math.cos(a)
      doorRadius = Math.min(doorRadius, r)
    })
    if (!Number.isFinite(doorRadius)) return null
    const doorAngle = Math.atan2(sx, sz)
    const ground = around(doorAngle, doorRadius, 0)
    if (!onGround(ground)) return null
    // The step around the base: its top, and how far out it goes
    const stepTop = (r: number) => {
      ray.set(around(doorAngle, r, ground.y + 0.3), direction.set(0, -1, 0))
      ray.far = 0.4
      const d = hitDistance()
      ray.far = Infinity
      return d === null ? null : ground.y + 0.3 - d
    }
    const door = around(doorAngle, doorRadius + 0.01, Math.max(ground.y, stepTop(doorRadius + 0.01) ?? ground.y))
    let edge = doorRadius
    while (edge < wall + 0.3 && stepTop(edge + 0.01) !== null) edge += 0.01
    const stepRadius = Math.max(doorRadius + 0.03, edge - 0.04)
    const step = around(doorAngle, stepRadius, stepTop(stepRadius) ?? ground.y)
    let outside: Vector3 | null = null
    for (const gap of [0.07, 0.1, 0.13, 0.04]) {
      const p = around(doorAngle, edge + gap, 0)
      if (onGround(p) && !blocked(p, tower)) {
        outside = p
        break
      }
    }
    if (!outside) return null

    // The gallery floor, then the lamp room wall inward and the railing outward
    const probe = 0.37
    ray.set(origin.set(center.x + probe, box.max.y + 1, center.z), direction.set(0, -1, 0))
    const drop = hitDistance()
    if (drop === null) return null
    const floorY = box.max.y + 1 - drop
    let inner = 0
    let outer = Infinity
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2
      for (const h of [0.04, 0.09]) {
        ray.set(around(a, probe, floorY + h), direction.set(-Math.sin(a), 0, -Math.cos(a)))
        const d = hitDistance()
        if (d !== null) inner = Math.max(inner, probe - d)
        ray.set(around(a, probe, floorY + h), direction.set(Math.sin(a), 0, Math.cos(a)))
        const e = hitDistance()
        if (e !== null) outer = Math.min(outer, probe + e)
      }
    }
    if (!Number.isFinite(outer) || outer - inner < 0.15) return null
    return {
      center,
      door,
      step,
      outside,
      floorY,
      innerRadius: inner + 0.035,
      outerRadius: outer - 0.085
    }
  }

  /** On top of a stool, facing the fire; walked up to from the fire side */
  private seatOnStool(stool: Mesh, fire: Vector3, onGround: (p: Vector3) => boolean): Spot | null {
    const box = new Box3().setFromObject(stool)
    const seat = box.getCenter(new Vector3()).setY(box.max.y)
    const toFire = fire.clone().sub(seat).setY(0).normalize()
    const position = seat.clone().addScaledVector(toFire, (box.max.x - box.min.x) / 2 + 0.06)
    if (!onGround(position)) return null
    return { position, facing: fire, taken: null, seat }
  }

  /** Two places on the blanket, either side of the middle, facing each other */
  private spotsOnBlanket(blanket: Mesh, onGround: (p: Vector3) => boolean): Spot[] {
    blanket.geometry.computeBoundingBox()
    const { min, max } = blanket.geometry.boundingBox!
    const center = new Vector3().applyMatrix4(blanket.matrixWorld)
    const spots: Spot[] = []
    for (const side of [-1, 1]) {
      const position = new Vector3(side * (max.x - min.x) * 0.36, 0, 0).applyMatrix4(blanket.matrixWorld)
      if (!onGround(position)) continue
      spots.push({ position, facing: center.clone(), taken: null, pose: CharacterState.SITTING })
    }
    return spots
  }

  /**
   * The swimming chair: lying with the back against the higher end, legs
   * toward the other. Reached from whichever side is free.
   */
  private loungerSpot(chair: Mesh, onGround: (p: Vector3) => boolean, blocked: (p: Vector3) => boolean): Spot | null {
    const box = new Box3().setFromObject(chair)
    const center = box.getCenter(new Vector3())
    const size = box.getSize(new Vector3())
    // Long horizontal axis, and the chair's height along it (raycasts from above)
    const axis = size.x > size.z ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1)
    const length = Math.max(size.x, size.z)
    const ray = new Raycaster()
    const topAt = (along: number) => {
      const p = center.clone().addScaledVector(axis, along)
      ray.set(p.setY(box.max.y + 1), new Vector3(0, -1, 0))
      return ray.intersectObject(chair, false)[0]?.point.y ?? null
    }
    let backEnd = 0
    let backTop = -Infinity
    for (const end of [-1, 1]) {
      for (let f = 0.25; f <= 0.5; f += 0.05) {
        const y = topAt(end * f * length)
        if (y !== null && y > backTop) {
          backTop = y
          backEnd = end
        }
      }
    }
    if (!backEnd) return null
    // Hips just in front of the backrest, facing the foot end
    const seatAlong = backEnd * 0.15 * length
    const seatY = topAt(seatAlong) ?? topAt(0)
    if (seatY === null) return null
    const seat = center.clone().addScaledVector(axis, seatAlong).setY(seatY)
    const facing = center.clone().addScaledVector(axis, -backEnd * length)
    // Walk up beside it (from the backrest toward the feet), else at the foot end
    const side = new Vector3(axis.z, 0, axis.x)
    const across = (axis.x ? size.z : size.x) / 2 + 0.08
    const approaches: Vector3[] = []
    for (const along of [seatAlong, 0, -backEnd * 0.3 * length]) {
      for (const s of [1, -1]) {
        approaches.push(center.clone().addScaledVector(axis, along).addScaledVector(side, s * across))
      }
    }
    approaches.push(center.clone().addScaledVector(axis, -backEnd * (length / 2 + 0.08)))
    const position = approaches.find((p) => onGround(p) && !blocked(p))
    return position ? { position, facing, taken: null, seat, pose: CharacterState.LOUNGING } : null
  }

  /**
   * Spots on the beach right before the water, all around the island. The
   * water is the blue part of the island's texture: march outward from the
   * middle until the ground under a point is water-colored.
   */
  private findFishingSpots(onGround: (p: Vector3) => boolean, blocked: (p: Vector3) => boolean) {
    const base = this.world.baseMesh
    const texture = (base.material as MeshStandardMaterial).map
    const image = texture?.image as CanvasImageSource & { width: number; height: number }
    if (!texture || !image?.width) return []
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return []
    context.drawImage(image, 0, 0)
    const pixels = context.getImageData(0, 0, image.width, image.height).data

    const ray = new Raycaster()
    const down = new Vector3(0, -1, 0)
    const from = new Vector3()
    const uv = new Vector2()
    const isWater = (x: number, z: number) => {
      ray.set(from.set(x, 50, z), down)
      const hit = ray.intersectObject(base, false)[0]
      if (!hit?.uv) return null
      texture.transformUv(uv.copy(hit.uv))
      const px = Math.min(image.width - 1, Math.floor(uv.x * image.width))
      const py = Math.min(image.height - 1, Math.floor(uv.y * image.height))
      const i = (py * image.width + px) * 4
      const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]]
      return b > r + 40 && g > r + 30
    }

    const bounds = this.world.innerBoundingBox
    const center = bounds.getCenter(new Vector3())
    const maxRadius = bounds.getSize(new Vector3()).length() / 2 + 3
    const spots: Spot[] = []
    const DIRECTIONS = 48
    for (let d = 0; d < DIRECTIONS; d++) {
      const a = (d / DIRECTIONS) * Math.PI * 2
      const dx = Math.cos(a)
      const dz = Math.sin(a)
      // Coarse march to the first water, then refine the shore line
      let land = -1
      let water = -1
      for (let r = 1; r < maxRadius; r += 0.2) {
        const w = isWater(center.x + dx * r, center.z + dz * r)
        if (w === null) break
        if (w) {
          water = r
          break
        }
        land = r
      }
      if (land < 0 || water < 0) continue
      while (water - land > 0.02) {
        const mid = (land + water) / 2
        if (isWater(center.x + dx * mid, center.z + dz * mid)) water = mid
        else land = mid
      }
      const position = new Vector3(center.x + dx * (land - 0.06), 0, center.z + dz * (land - 0.06))
      const target = new Vector3(center.x + dx * (water + 0.32), 0, center.z + dz * (water + 0.32))
      if (!isWater(target.x, target.z)) continue
      if (!onGround(position) || !onGround(target) || blocked(position)) continue
      if (spots.some((s) => s.position.distanceTo(position) < 0.7)) continue
      spots.push({ position, facing: target, taken: null, water: target })
    }
    return spots
  }

  /**
   * Three seats along the bench, facing the fire. The bench model is long
   * along its local Z; the Skybud walks up to the front edge, then hops on.
   */
  private seatsOnBench(bench: Mesh, facing: Vector3, onGround: (p: Vector3) => boolean) {
    const geometry = bench.geometry
    if (!geometry.boundingBox) geometry.computeBoundingBox()
    const { min, max } = geometry.boundingBox!
    bench.updateWorldMatrix(true, false)
    const toWorld = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(bench.matrixWorld)
    // The long side closer to the fire is the front
    const front = toWorld(max.x, 0, 0).distanceTo(facing) < toWorld(min.x, 0, 0).distanceTo(facing) ? max.x : min.x
    const seats: Spot[] = []
    for (const f of [-0.55, 0, 0.55]) {
      const z = ((min.z + max.z) / 2) + f * ((max.z - min.z) / 2)
      const seat = toWorld((min.x + max.x) / 2, max.y, z)
      // A step in front of the edge, on the ground
      const position = toWorld(front * 2.2, 0, z)
      if (!onGround(position)) continue
      seats.push({ position, facing, taken: null, seat })
    }
    return seats
  }

  /** Walkers that routines may use (not being designed, not posing for a screenshot) */
  private eligible(walker: Walker) {
    if (!walker.object || walker.paused) return false
    // A draft open in the creation studio is left alone. A Skybud that is
    // only being looked at (clicked) carries on with whatever it's doing.
    if (!walker.isMinted && Walker.focusedWalker === walker) return false
    return true
  }

  private isFree(walker: Walker) {
    return !this.activities.has(walker) && this.eligible(walker)
  }

  private endActivity(walker: Walker) {
    const activity = this.activities.get(walker)
    if (!activity) return
    this.activities.delete(walker)
    if ('spot' in activity) activity.spot.taken = null
    if (activity.kind === 'fishing') {
      walker.fishingRod?.dispose()
      walker.fishingRod = null
    }
    if (activity.kind === 'lighthouse') {
      walker.binoculars?.dispose()
      walker.binoculars = null
    }
    if (!walker.object) return
    if (activity.kind === 'lighthouse' && this.lighthouse) {
      // Interrupted inside or up on the gallery: back at the door
      if (walker.concealed || walker.object.position.y > this.lighthouse.door.y + 0.3) {
        walker.teleport(this.lighthouse.outside)
      }
      walker.conceal(false)
    }
    walker.cancelGoal()
    walker.releasePose()
    walker.handheldLantern.hidden = false
    walker.speedFactor = this.ambientSpeed()
  }

  /** Walking speed multiplier for the current weather */
  private ambientSpeed() {
    return 1 - this.weather.snowAmount * 0.25 - this.weather.fogAmount * 0.15
  }

  private sendTo(walker: Walker, activity: Activity & { spot: Spot }, pose: CharacterState, onArrive?: () => void) {
    activity.spot.taken = walker
    this.activities.set(walker, activity)
    const { spot } = activity
    walker.goTo(spot.position, {
      // Close enough to hop onto a seat (the bench itself is in the way)
      radius: spot.seat ? 0.08 : 0.05,
      onDone: (arrived) => {
        if (this.activities.get(walker) !== activity) return
        if (!arrived) {
          this.gaveUp.add(walker)
          this.endActivity(walker)
          return
        }
        // Someone got there first (a Skybud still on it, a party guest...)
        if (this.occupied(spot, walker)) {
          this.endActivity(walker)
          return
        }
        walker.speedFactor = 1
        if (spot.seat) walker.holdPose(spot.pose ?? CharacterState.SITTING_CHAIR, spot.facing, spot.seat)
        else walker.holdPose(spot.pose ?? pose, spot.facing)
        onArrive?.()
      }
    })
  }

  /** All the seats (bench, stools, loungers, blanket), for keeping other things off them */
  private get seats() {
    return [...this.fireSeats, ...this.loungers, ...this.picnicSpots]
  }

  /**
   * Someone other than `except` is physically on the spot: sitting on its
   * seat, or holding a pose where it stands. Spots are reserved (`taken`)
   * when a Skybud is sent there, but a Skybud can also still be on a seat it
   * no longer holds (hopping down, frozen while paused...), so seats are
   * checked for real before anyone is sent to or settles on one.
   */
  private occupied(spot: Spot, except: Walker | null = spot.taken) {
    const at = spot.seat ?? spot.position
    for (const walker of Walker.walkers) {
      if (walker === except || !walker.object) continue
      const seat = walker.seatedAt
      if (seat && Math.hypot(seat.x - at.x, seat.z - at.z) < 0.07) return true
      if (!walker.heldPose && !walker.paused) continue
      const p = walker.object.position
      if (Math.hypot(p.x - at.x, p.z - at.z) < 0.07) return true
    }
    return false
  }

  /** Too close to a seat to stand there (it's in the way, or someone may sit down) */
  private nearSeat(p: Vector3) {
    return this.seats.some((s) => {
      const at = s.seat ?? s.position
      return Math.hypot(at.x - p.x, at.z - p.z) < 0.15
    })
  }

  private nearestFreeSpot(spots: Spot[], from: Vector3) {
    let best: Spot | null = null
    let bestDistance = Infinity
    for (const spot of spots) {
      if (spot.taken || this.occupied(spot, null)) continue
      const d = spot.position.distanceToSquared(from)
      if (d < bestDistance) {
        bestDistance = d
        best = spot
      }
    }
    return best
  }

  update(delta: number, viewportHeight: number, pixelRatio: number) {
    this.confetti.update(delta, viewportHeight, pixelRatio)
    this.timer += delta
    if (this.timer < TICK) return
    const dt = this.timer
    this.timer = 0

    if (!this.spotsReady) this.setupSpots()
    if (!this.spotsReady) return

    // Forget walkers that left the island, release those that became busy
    for (const walker of [...this.activities.keys()]) {
      if (!walker.object || !Walker.walkers.includes(walker)) {
        const activity = this.activities.get(walker)!
        if ('spot' in activity) activity.spot.taken = null
        this.activities.delete(walker)
      } else if (!this.eligible(walker)) {
        this.endActivity(walker)
      }
    }

    this.updateWeatherMood()
    this.updateRain(dt)
    this.updateCampfire(dt)
    this.updateRests(dt)
    this.updateFishing(dt)
    this.updateLighthouse(dt)
    this.updateBirthdays(dt)
  }

  /** Snow and fog slow everyone down a little */
  private updateWeatherMood() {
    const speed = this.ambientSpeed()
    for (const walker of Walker.walkers) {
      if (!this.activities.has(walker)) walker.speedFactor = speed
    }
    // Catching snowflakes
    if (this.weather.snowAmount > 0.5 && Math.random() < 0.12) {
      const walker = pick(Walker.walkers)
      if (walker && this.isFree(walker) && walker.isAvailable) {
        const p = walker.object.position
        if (walker.waveAt(new Vector3(p.x + Math.random() - 0.5, p.y, p.z + Math.random() - 0.5)) && Math.random() < 0.4) {
          walker.say(pick(SNOW_JOY))
        }
      }
    }
  }

  private updateRain(dt: number) {
    const amount = this.weather.rainAmount
    const wasRaining = this.raining
    this.raining = this.raining ? amount > 0.1 : amount > 0.35

    if (this.raining && !wasRaining) {
      this.gaveUp.clear()
      this.rainLovers.clear()
      this.endParty()
      for (const walker of Walker.walkers) {
        if (Math.random() < 0.25) this.rainLovers.add(walker)
      }
      // Everyone leaves the fire
      for (const [walker, activity] of this.activities) {
        if (activity.kind === 'campfire') this.endActivity(walker)
      }
    }
    if (!this.raining && wasRaining) {
      for (const [walker, activity] of [...this.activities]) {
        if (activity.kind === 'shelter') this.endActivity(walker)
      }
      this.rainLovers.clear()
      return
    }
    if (!this.raining) return

    // Run for cover (a few walkers per tick, so it isn't one synchronized stampede)
    let sent = 0
    for (const walker of shuffle([...Walker.walkers])) {
      if (sent >= 4) break
      if (!this.isFree(walker) || this.rainLovers.has(walker) || this.gaveUp.has(walker)) continue
      const spot = this.nearestFreeSpot(this.shelterSpots, walker.object.position)
      if (!spot) {
        // Nowhere dry left: enjoy it
        this.rainLovers.add(walker)
        continue
      }
      sent++
      this.sendTo(walker, { kind: 'shelter', spot }, CharacterState.IDLE)
      walker.speedFactor = 1.7
    }

    // The ones who stay out dance in the rain
    if (Math.random() < dt * 0.5) {
      const walker = pick([...this.rainLovers])
      if (walker && this.isFree(walker) && walker.isAvailable) {
        const p = walker.object.position
        walker.waveAt(new Vector3(p.x + Math.random() - 0.5, p.y, p.z + Math.random() - 0.5))
        if (Math.random() < 0.5) walker.say(pick(RAIN_JOY))
      }
    }
  }

  private updateCampfire(dt: number) {
    const cycle = this.world.dayNightCycle
    const wasNight = this.night
    // Head over at dusk, stay until dawn
    this.night = this.night ? cycle.nightFactor > 0.25 : cycle.nightFactor > 0.45
    const wanted = this.night && !this.raining

    const seated = [...this.activities].filter(([, a]) => a.kind === 'campfire')
    if (!wanted) {
      for (const [walker] of seated) this.endActivity(walker)
      return
    }
    if (!wasNight) {
      this.gaveUp.clear()
      this.refillTimer = 0
    }

    // The laziest Skybuds gather around the fire, the rest go on with their lanterns
    this.refillTimer -= dt
    if (this.refillTimer <= 0) {
      this.refillTimer = 6
      const goers = Math.ceil(Walker.walkers.length * 0.4)
      const free = (spots: Spot[]) => spots.filter((s) => !s.taken).length
      let missing = Math.min(goers - seated.length, free(this.campfireSeats) + free(this.fireSeats))
      if (missing > 0) {
        // Lazy ones first, but not from the far end of the island (the night is short)
        const center = this.campfireCenter!
        const score = (w: Walker) => w.walkerInfo.laziness * 2 - w.object.position.distanceTo(center) / 5
        const candidates = Walker.walkers
          .filter((w) => this.isFree(w) && !this.gaveUp.has(w))
          .sort((a, b) => score(b) - score(a))
        for (const walker of candidates) {
          if (missing <= 0) break
          const spot =
            this.nearestFreeSpot(this.fireSeats, walker.object.position) ??
            this.nearestFreeSpot(this.campfireSeats, walker.object.position)
          if (!spot) break
          missing--
          this.sendTo(walker, { kind: 'campfire', spot }, CharacterState.SITTING, () => {
            walker.handheldLantern.hidden = true
          })
          // Brisk walk toward the warmth
          walker.speedFactor = 1.35
        }
      }
    }

    // Fireside chatter
    if (Math.random() < dt * 0.12) {
      const sitting = seated.map(([w]) => w).filter((w) => w.heldPose === CharacterState.SITTING || w.heldPose === CharacterState.SITTING_CHAIR)
      const walker = pick(sitting)
      if (walker) walker.say(walker.walkerInfo.talkative ? pick(FIRESIDE_CHATTER) : 'zzz', 3)
    }
  }

  /** Sunny enough to lie in the sun */
  private get sunny() {
    const w = this.weather
    return !this.night && w.rainAmount < 0.1 && w.snowAmount < 0.1 && w.fogAmount < 0.3
  }

  /** By day, now and then a lazy Skybud goes and sits on the bench (or lounges on the swimming chair) for a while */
  private updateRests(dt: number) {
    const busy = this.night || this.raining
    for (const [walker, activity] of [...this.activities]) {
      if (activity.kind !== 'rest') continue
      if (walker.heldPose) activity.timeLeft -= dt
      if (activity.timeLeft <= 0 || busy) this.endActivity(walker)
    }
    if (busy || this.party) return
    this.restTimer -= dt
    if (this.restTimer > 0) return
    this.restTimer = 15 + Math.random() * 25
    // Lounging and picnics are for sunny days; the seats by the fire any day
    const roll = Math.random()
    const where: RestPlace = this.sunny && roll < 0.4 ? 'lounger' : this.sunny && roll < 0.7 ? 'picnic' : 'bench'
    const free = this.nearestFreeSpot(this.restSpots(where), this.campfireCenter ?? new Vector3())
    if (!free) return
    // The laziest of those not too far away
    const score = (w: Walker) => w.walkerInfo.laziness * 2 - w.object.position.distanceTo(free.position) / 4
    const candidates = Walker.walkers
      .filter((w) => this.isFree(w) && w.isAvailable)
      .sort((a, b) => score(b) - score(a))
      .slice(0, 3)
    const walker = pick(candidates)
    if (!walker || !this.rest(walker, where)) return
    // A picnic is better with a friend
    if (where === 'picnic') {
      const friend = pick(candidates.filter((w) => w !== walker))
      if (friend) this.rest(friend, 'picnic')
    }
  }

  private restSpots(where: RestPlace) {
    return where === 'bench' ? this.fireSeats : where === 'lounger' ? this.loungers : this.picnicSpots
  }

  /**
   * Sends a Skybud to sit by the fire (bench or stool), lounge on a swimming
   * chair or sit on the picnic blanket, for `seconds` (by day)
   */
  rest(walker: Walker, where: RestPlace, seconds = 20 + Math.random() * 25) {
    const spot = this.nearestFreeSpot(this.restSpots(where), walker.object.position)
    if (!spot || !this.eligible(walker)) return false
    this.endActivity(walker)
    this.sendTo(walker, { kind: 'rest', spot, timeLeft: seconds }, CharacterState.SITTING_CHAIR)
    return true
  }

  /** By day, a Skybud or two head to the beach with a fishing rod */
  private updateFishing(dt: number) {
    const busy = this.night || this.raining
    for (const [walker, activity] of [...this.activities]) {
      if (activity.kind !== 'fishing') continue
      if (busy) {
        this.endActivity(walker)
        continue
      }
      if (activity.stage === 'walk') continue
      activity.timer -= dt
      activity.timeLeft -= dt
      if (activity.timer > 0) continue
      const rod = walker.fishingRod
      const facing = activity.spot.facing
      if (activity.stage === 'cast') {
        // Reel in right after one of the clip's nibbles (one every 6 s)
        activity.stage = 'wait'
        activity.timer = 6 * (1 + Math.floor(Math.random() * 3)) + 6 * FISHING_NIBBLE + 0.2
        walker.holdPose(CharacterState.FISHING, facing)
      } else if (activity.stage === 'wait') {
        const caught = Math.random() < 0.7
        if (rod) rod.hooked = caught
        activity.stage = 'catch'
        activity.timer = 3
        walker.holdPose(CharacterState.FISHING_CATCH, facing)
        setTimeout(() => {
          if (this.activities.get(walker) === activity) walker.say(pick(caught ? FISH_CAUGHT : FISH_MISSED), 2.5)
        }, 700)
      } else if (activity.timeLeft > 8) {
        activity.stage = 'cast'
        activity.timer = 1.6
        if (rod) rod.hooked = false
        walker.holdPose(CharacterState.FISHING_CAST, facing)
      } else {
        this.endActivity(walker)
      }
    }
    if (busy || this.party) return
    this.fishingTimer -= dt
    if (this.fishingTimer > 0) return
    this.fishingTimer = 25 + Math.random() * 30
    const fishing = [...this.activities.values()].filter((a) => a.kind === 'fishing').length
    if (fishing >= 2) return
    const walker = pick(Walker.walkers.filter((w) => this.isFree(w) && w.isAvailable))
    if (walker) this.goFishing(walker)
  }

  /** Sends a Skybud to the nearest free spot on the beach with a fishing rod */
  goFishing(walker: Walker, seconds = 50 + Math.random() * 50) {
    const spot = this.nearestFreeSpot(this.fishingSpots, walker.object.position)
    if (!spot?.water || !this.eligible(walker)) return false
    this.endActivity(walker)
    const activity: Activity & { kind: 'fishing' } = { kind: 'fishing', spot, timeLeft: seconds, stage: 'walk', timer: 0 }
    this.sendTo(walker, activity, CharacterState.FISHING_CAST, () => {
      activity.stage = 'cast'
      activity.timer = 1.6
    })
    // Carries the rod (lantern put away) on the way there
    walker.fishingRod = new FishingRod(walker, spot.water)
    walker.handheldLantern.hidden = true
    return true
  }

  /** By day, now and then a Skybud climbs the lighthouse to look out with binoculars */
  private updateLighthouse(dt: number) {
    if (!this.lighthouse) return
    const busy = this.night || this.raining
    let visiting = false
    for (const [walker, activity] of [...this.activities]) {
      if (activity.kind !== 'lighthouse') continue
      visiting = true
      if (busy) {
        // Not set off yet: never mind. Up there: one last look and back down
        if (activity.stage === 'walk') {
          this.endActivity(walker)
          continue
        }
        activity.looks = Math.min(activity.looks, 1)
        if (activity.stage === 'look') activity.timer = Math.min(activity.timer, 1)
      }
      if (activity.stage !== 'climb' && activity.stage !== 'look' && activity.stage !== 'descend') continue
      activity.timer -= dt
      if (activity.timer <= 0) this.lighthouseStep(walker, activity)
    }
    if (busy || this.party || visiting) return
    this.lighthouseTimer -= dt
    if (this.lighthouseTimer > 0) return
    this.lighthouseTimer = 70 + Math.random() * 80
    // The livelier Skybuds are the ones who climb all those stairs
    const candidates = Walker.walkers
      .filter((w) => this.isFree(w) && w.isAvailable)
      .sort((a, b) => a.walkerInfo.laziness - b.walkerInfo.laziness)
      .slice(0, 4)
    const walker = pick(candidates)
    if (walker) this.visitLighthouse(walker)
  }

  /** Sends a Skybud up the lighthouse to look out with binoculars */
  visitLighthouse(walker: Walker, looks = 1 + Math.floor(Math.random() * 3)) {
    const tower = this.lighthouse
    if (!tower || !this.eligible(walker)) return false
    if ([...this.activities.values()].some((a) => a.kind === 'lighthouse')) return false
    this.endActivity(walker)
    const activity: Activity & { kind: 'lighthouse' } = { kind: 'lighthouse', stage: 'walk', timer: 0, angle: 0, looks }
    this.activities.set(walker, activity)
    walker.handheldLantern.hidden = true
    walker.binoculars = new Binoculars(walker)
    walker.goTo(tower.outside, {
      radius: 0.06,
      onDone: (arrived) => {
        if (this.activities.get(walker) !== activity) return
        if (!arrived) {
          this.endActivity(walker)
          return
        }
        // Up the step and in through the door
        activity.stage = 'enter'
        walker.walkStraight(tower.step, () => {
          if (this.activities.get(walker) !== activity) return
          walker.walkStraight(tower.door, () => {
            if (this.activities.get(walker) !== activity) return
            walker.conceal(true)
            activity.stage = 'climb'
            activity.timer = 4 + Math.random() * 3
          })
        })
      }
    })
    return true
  }

  /** On the gallery, `radius` from the tower's axis */
  private gallery(angle: number, radius: number) {
    const { center, floorY } = this.lighthouse!
    return new Vector3(center.x + Math.sin(angle) * radius, floorY, center.z + Math.cos(angle) * radius)
  }

  /** Puts a Skybud somewhere out of a doorway, already facing the way it's heading */
  private emerge(walker: Walker, from: Vector3, toward: Vector3) {
    walker.teleport(from)
    walker.faceTowards(toward)
    walker.object.rotation.y = Math.atan2(walker.direction.x, walker.direction.z)
    walker.conceal(false)
  }

  /** Moves a lighthouse visit on once a timed stage (climbing, looking, coming down) is over */
  private lighthouseStep(walker: Walker, activity: Activity & { kind: 'lighthouse' }) {
    const tower = this.lighthouse!
    const current = () => this.activities.get(walker) === activity
    const lookOut = () => {
      if (!current()) return
      activity.stage = 'look'
      activity.timer = 7 + Math.random() * 5
      walker.holdPose(CharacterState.BINOCULARS, this.gallery(activity.angle, 10))
      if (walker.walkerInfo.talkative && Math.random() < 0.5) {
        setTimeout(() => {
          if (current() && activity.stage === 'look') walker.say(pick(LOOKOUT_WOW), 3)
        }, 2000 + Math.random() * 3000)
      }
    }
    if (activity.stage === 'climb') {
      // Out onto the gallery, over to the railing
      activity.angle = Math.random() * Math.PI * 2
      const to = this.gallery(activity.angle, tower.outerRadius)
      this.emerge(walker, this.gallery(activity.angle, tower.innerRadius), to)
      activity.stage = 'stroll'
      walker.walkStraight(to, lookOut)
    } else if (activity.stage === 'look') {
      activity.looks--
      if (activity.looks > 0) {
        // A stroll round the gallery (short enough to clear the lamp room)
        activity.angle += (Math.random() < 0.5 ? -1 : 1) * (0.6 + Math.random() * 0.7)
        activity.stage = 'stroll'
        walker.walkStraight(this.gallery(activity.angle, tower.outerRadius), lookOut)
      } else {
        activity.stage = 'leave'
        walker.walkStraight(this.gallery(activity.angle, tower.innerRadius), () => {
          if (!current()) return
          walker.conceal(true)
          activity.stage = 'descend'
          activity.timer = 3 + Math.random() * 2
        })
      }
    } else if (activity.stage === 'descend') {
      this.emerge(walker, tower.door, tower.step)
      activity.stage = 'exit'
      walker.walkStraight(tower.step, () => {
        if (!current()) return
        walker.walkStraight(tower.outside, () => {
          if (current()) this.endActivity(walker)
        })
      })
    }
  }

  /** Mint anniversary (or forced for testing) */
  isBirthday(walker: Walker) {
    const info = walker.walkerInfo
    if (this.forcedBirthdays.has(info.tokenId || -walker.id - 1)) return true
    const minted = info.mintedAt
    if (!minted) return false
    const today = new Date()
    return (
      today.getFullYear() > minted.getFullYear() &&
      today.getMonth() === minted.getMonth() &&
      today.getDate() === minted.getDate()
    )
  }

  /** Makes a Skybud celebrate today, whatever its mint date (debug) */
  celebrate(walker: Walker) {
    this.forcedBirthdays.add(walker.walkerInfo.tokenId || -walker.id - 1)
    this.birthdayCheck = 0
    this.partyCooldown = 0
    this.endParty()
  }

  private updateBirthdays(dt: number) {
    this.birthdayCheck -= dt
    if (this.birthdayCheck <= 0) {
      this.birthdayCheck = 30
      for (const walker of Walker.walkers) {
        const birthday = this.isBirthday(walker)
        if (birthday && !walker.partyHat) walker.partyHat = new PartyHat(walker)
        if (!birthday && walker.partyHat) {
          walker.partyHat.dispose()
          walker.partyHat = null
        }
      }
    }

    if (this.party) {
      this.updateParty(dt)
      return
    }
    this.partyCooldown -= dt
    if (this.partyCooldown > 0 || this.raining || this.night) return
    this.partyCooldown = 50 + Math.random() * 40

    const hosts = Walker.walkers.filter((w) => w.partyHat && this.isFree(w))
    const host = pick(hosts)
    if (host) this.startParty(host)
  }

  private startParty(host: Walker) {
    const center = host.object.position
    const guests = Walker.walkers
      .filter((w) => w !== host && this.isFree(w))
      .map((w) => ({ w, d: w.object.position.distanceTo(center) }))
      .filter(({ d }) => d < 6)
      .sort((a, b) => a.d - b.d)
      .slice(0, 6)
      .map(({ w }) => w)
    if (guests.length === 0) return

    const party: Party = { host, guests: new Set(), arrived: new Set(), phase: 'gather', timer: 25 }
    this.party = party
    this.activities.set(host, { kind: 'party-host' })
    host.holdPose(CharacterState.IDLE)

    // A ring around the host, on walkable ground
    const start = Math.random() * Math.PI * 2
    guests.forEach((guest, i) => {
      const a = start + (i / guests.length) * Math.PI * 2
      const spot = new Vector3(center.x + Math.cos(a) * 0.32, center.y, center.z + Math.sin(a) * 0.32)
      // On walkable ground, not inside a prop or on top of a seat
      if (this.world.getGroundHeight(spot.x, spot.z) === null || this.blocked(spot) || this.nearSeat(spot)) return
      const activity: Activity = { kind: 'party-guest' }
      this.activities.set(guest, activity)
      party.guests.add(guest)
      guest.goTo(spot, {
        radius: 0.06,
        onDone: (arrived) => {
          if (this.activities.get(guest) !== activity) return
          if (!arrived) {
            party.guests.delete(guest)
            this.endActivity(guest)
            return
          }
          guest.holdPose(CharacterState.IDLE, host.object.position)
          party.arrived.add(guest)
        }
      })
    })
    host.say(`It's my birthday!`, 4)
  }

  private updateParty(dt: number) {
    const party = this.party!
    if (!this.activities.has(party.host) || this.raining) {
      this.endParty()
      return
    }
    party.timer -= dt
    if (party.phase === 'gather') {
      const everyone = party.guests.size > 0 && party.arrived.size >= party.guests.size
      if (!everyone && party.timer > 0) return
      if (party.arrived.size === 0) {
        this.endParty()
        return
      }
      party.phase = 'celebrate'
      party.timer = 9
      const head = party.host.object.position.clone()
      head.y += 0.35
      this.confetti.burst(head, 110)
      // The host waves, the guests cheer one after another
      this.activities.set(party.host, { kind: 'party-host' })
      party.host.releasePose()
      party.host.waveAt()
      let delay = 300
      for (const guest of party.arrived) {
        setTimeout(() => {
          if (this.party === party && guest.heldPose) {
            guest.holdPose(CharacterState.TALKING, party.host.object.position)
            guest.say(pick(BIRTHDAY_WISHES), 2.5)
          }
        }, delay)
        delay += 450 + Math.random() * 400
      }
      setTimeout(() => {
        if (this.party === party) this.confetti.burst(head, 70)
      }, 2500)
      return
    }
    if (party.timer <= 0) this.endParty()
  }

  private endParty() {
    const party = this.party
    if (!party) return
    this.party = null
    this.endActivity(party.host)
    for (const guest of party.guests) this.endActivity(guest)
  }

  /** A shooting star crossed the sky: some Skybuds look up and wave */
  onShootingStar(direction: Vector3) {
    let exclaimed = false
    for (const walker of Walker.walkers) {
      if (!this.isFree(walker) || !walker.isAvailable || Math.random() > 0.5) continue
      setTimeout(() => {
        if (!walker.object) return
        const target = walker.object.position.clone().addScaledVector(direction, 10)
        if (walker.waveAt(target) && !exclaimed && Math.random() < 0.3) {
          exclaimed = true
          walker.say(pick(STAR_WOW), 2.5)
        }
      }, 150 + Math.random() * 900)
    }
  }

  onAirshipDeparture() {
    this.airshipWavers.clear()
  }

  /** Skybuds near the airship's path wave at it as it goes by */
  onAirshipNearby(position: Vector3) {
    for (const walker of Walker.walkers) {
      if (this.airshipWavers.has(walker) || !this.isFree(walker) || !walker.isAvailable) continue
      const p = walker.object.position
      if (Math.hypot(p.x - position.x, p.z - position.z) > 8) continue
      this.airshipWavers.add(walker)
      if (Math.random() > 0.6) continue
      walker.waveAt(position)
      if (Math.random() < 0.15) walker.say('Hello up there!', 2.5)
    }
  }
}
