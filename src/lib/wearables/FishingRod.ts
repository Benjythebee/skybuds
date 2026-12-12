import {
  BufferAttribute,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  DynamicDrawUsage,
  Euler,
  Group,
  IcosahedronGeometry,
  Line,
  LineBasicMaterial,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  SphereGeometry,
  Vector3
} from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { CharacterState, Walker } from '../Walker'
import { FISHING_CAST_RELEASE, FISHING_NIBBLE } from '../animations/proceduralClips'

/**
 * A fishing rod held in the right hand, with its line, bobber and (when
 * something bites) a fish. Not an on-chain wearable: IslandLife hands one to
 * a Skybud for the length of a fishing trip.
 *
 * The rod follows the hand bone; the line and bobber are in world space and
 * follow the walker's fishing clips (FishingCast throws the bobber out to
 * `water`, Fishing bobs it with a nibble, FishingCatch reels it in), reading
 * the clip's time so they stay in step with the animation.
 */

/** Rod size and grip in the hand bone's space (armature units: a Skybud is ~2 tall) */
const ROD_LENGTH = 3.4
const GRIP_OFFSET = new Vector3(0, 0.12, 0.05)
const GRIP_ROTATION = new Euler(Math.PI / 2, 0, 0)
/** World units */
const BOBBER_RADIUS = 0.007
const HANG = 0.035
const FISH_SIZE = 0.024

let shared: {
  rod: BufferGeometry
  rodMaterial: MeshStandardMaterial
  bobber: BufferGeometry
  bobberMaterial: MeshStandardMaterial
  fish: BufferGeometry
  fishMaterial: MeshStandardMaterial
  lineMaterial: LineBasicMaterial
} | null = null

const getShared = () => {
  if (shared) return shared
  // Handle + tapering rod along +Y, base at the grip
  const handle = new CylinderGeometry(0.07, 0.08, 0.7, 6)
  handle.translate(0, 0.1, 0)
  const rod = new CylinderGeometry(0.012, 0.045, ROD_LENGTH, 5)
  rod.translate(0, ROD_LENGTH / 2, 0)
  const reel = new CylinderGeometry(0.12, 0.12, 0.08, 8)
  reel.rotateZ(Math.PI / 2)
  reel.translate(0.1, 0.5, 0)
  // Fish: a flat body with a fanned tail, nose up at y=0 (it hangs from its
  // mouth), ~FISH_SIZE * 1.6 long
  const body = new IcosahedronGeometry(0.5, 1)
  body.scale(0.32, 1, 0.6)
  body.translate(0, -0.5, 0)
  const tail = new ConeGeometry(0.4, 0.45, 4)
  tail.scale(0.2, 1, 1)
  tail.translate(0, -1.15, 0)
  const fish = mergeGeometries([body.toNonIndexed(), tail.toNonIndexed()])!
  fish.scale(FISH_SIZE, FISH_SIZE, FISH_SIZE)
  shared = {
    rod: mergeGeometries([handle.toNonIndexed(), rod.toNonIndexed(), reel.toNonIndexed()])!,
    rodMaterial: new MeshStandardMaterial({ color: 0x8a5a2b, roughness: 0.6, flatShading: true }),
    bobber: new SphereGeometry(BOBBER_RADIUS, 8, 6),
    bobberMaterial: new MeshStandardMaterial({ color: 0xff3b30, roughness: 0.4 }),
    fish,
    fishMaterial: new MeshStandardMaterial({ color: 0xff8a3d, roughness: 0.35, metalness: 0.1, flatShading: true }),
    lineMaterial: new LineBasicMaterial({ color: 0xf2f2f2, transparent: true, opacity: 0.8 })
  }
  return shared
}

const SEGMENTS = 14
const _tip = new Vector3()
const _a = new Vector3()
const _grip = new Matrix4().compose(GRIP_OFFSET, new Quaternion().setFromEuler(GRIP_ROTATION), new Vector3(1, 1, 1))

export class FishingRod {
  private rod: Mesh
  private bobber: Mesh
  private fish: Mesh
  private line: Line
  private positions: Float32Array
  private group = new Group()
  /** Bobber position (world) */
  private bobberAt = new Vector3()
  private releaseFrom = new Vector3()
  /** Something on the hook: the fish shows when the line comes in */
  hooked = false

  constructor(
    private walker: Walker,
    /** Where the bobber lands, on the water surface */
    public water: Vector3
  ) {
    const s = getShared()
    this.rod = new Mesh(s.rod, s.rodMaterial)
    this.rod.castShadow = true
    this.bobber = new Mesh(s.bobber, s.bobberMaterial)
    this.fish = new Mesh(s.fish, s.fishMaterial)
    this.fish.visible = false
    this.positions = new Float32Array((SEGMENTS + 1) * 3)
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(this.positions, 3).setUsage(DynamicDrawUsage))
    this.line = new Line(geometry, s.lineMaterial)
    for (const object of [this.rod, this.bobber, this.fish, this.line]) {
      object.matrixAutoUpdate = false
      object.frustumCulled = false
      this.group.add(object)
    }
    this.group.matrixAutoUpdate = false
    walker.scene.add(this.group)
  }

  /** Call after the scene's world matrices are up to date (render loop) */
  update() {
    const bone = this.walker.getBone('handR')
    if (!bone) return
    const visible = this.walker.object.visible
    this.group.visible = visible
    if (!visible) return

    // Rod: hand bone * grip
    this.rod.matrix.multiplyMatrices(bone.matrixWorld, _grip)
    this.rod.matrixWorld.copy(this.rod.matrix)
    _tip.set(0, ROD_LENGTH, 0).applyMatrix4(this.rod.matrix)

    const state = this.walker.currentState
    const t = Walker.animationManager.getActionTime(this.walker)
    const hanging = _a.copy(_tip).setY(_tip.y - HANG)
    let sag = 0
    let inWater = false
    let showFish = false
    if (state === CharacterState.FISHING_CAST) {
      if (t < FISHING_CAST_RELEASE) {
        this.bobberAt.copy(hanging)
        this.releaseFrom.copy(hanging)
      } else {
        // Flies out on an arc
        const u = Math.min(1, (t - FISHING_CAST_RELEASE) / 0.45)
        this.bobberAt.lerpVectors(this.releaseFrom, this.water, u)
        this.bobberAt.y += Math.sin(u * Math.PI) * 0.07
        inWater = u >= 1
        sag = u * 0.25
      }
    } else if (state === CharacterState.FISHING) {
      const duration = 6
      const phase = (t % duration) / duration
      const nibble = Math.max(0, 1 - Math.abs(phase - FISHING_NIBBLE) / 0.03)
      this.bobberAt.copy(this.water)
      this.bobberAt.y += Math.sin(performance.now() / 400) * 0.0015 - nibble * 0.006
      inWater = true
      sag = 0.25
    } else if (state === CharacterState.FISHING_CATCH) {
      // Out of the water and up to dangle under the tip
      const u = Math.min(1, Math.max(0, (t - 0.25) / 0.5))
      this.bobberAt.lerpVectors(this.water, hanging, u)
      this.bobberAt.y += Math.sin(u * Math.PI) * 0.05
      inWater = u === 0
      sag = (1 - u) * 0.25
      showFish = this.hooked && u > 0
    } else {
      this.bobberAt.copy(hanging)
    }
    if (inWater) this.bobberAt.y += BOBBER_RADIUS * 0.3

    this.bobber.matrix.makeTranslation(this.bobberAt.x, this.bobberAt.y, this.bobberAt.z)
    this.bobber.matrixWorld.copy(this.bobber.matrix)

    this.fish.visible = showFish
    if (showFish) {
      // Wiggling under the bobber
      const wiggle = Math.sin(performance.now() / 70) * 0.5
      this.fish.matrix.makeRotationY(wiggle).setPosition(this.bobberAt.x, this.bobberAt.y - BOBBER_RADIUS * 0.8, this.bobberAt.z)
      this.fish.matrixWorld.copy(this.fish.matrix)
    }

    // Line from the tip to the bobber, sagging when it's out on the water
    const distance = _tip.distanceTo(this.bobberAt)
    for (let i = 0; i <= SEGMENTS; i++) {
      const u = i / SEGMENTS
      _a.lerpVectors(_tip, this.bobberAt, u)
      _a.y -= Math.sin(u * Math.PI) * distance * sag * (1 - u * 0.5)
      _a.toArray(this.positions, i * 3)
    }
    this.line.geometry.attributes.position.needsUpdate = true
  }

  dispose() {
    this.group.removeFromParent()
    this.line.geometry.dispose()
  }
}
