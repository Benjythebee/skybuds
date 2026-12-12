import {
  ArrowHelper,
  Box3,
  BoxGeometry,
  Group,
  LoadingManager,
  Mesh,
  MeshStandardMaterial,
  SkinnedMesh,
  Raycaster,
  Scene,
  Object3D,
  Vector3,
  Box3Helper,
  PerspectiveCamera,
  Frustum,
  Bone,
  Vector2,
  Euler,
  MathUtils,
  Spherical
} from 'three'
import { World, worldParameters } from './World'
import { GLTFLoader, SkeletonUtils } from 'three/examples/jsm/Addons.js'
import { gui } from './config'
import { AnimationManager } from './animationManager'
import { EventEmitter } from 'events'
import { Wearable } from './wearables/Wearable'
import { isViewMode } from './utils/featureFlags'
import { applyTransforms, gaussianRandom } from './utils/utils'
import { SpeechBubble } from './SpeechBubble'
import { HandheldLantern } from './wearables/HandheldLantern'
import { applyRimLight } from './atmosphere/materials'
import { PartyHat } from './wearables/PartyHat'
import { SEAT_HEIGHT } from './animations/proceduralClips'
import { FishingRod } from './wearables/FishingRod'
import { Binoculars } from './wearables/Binoculars'

const conversationalHellos = [
  'Hello!',
  'Hi there!',
  'Greetings!',
  'Howdy!',
  "What's up?",
  'Hey!',
  'Salutations!',
  'Bonjour!',
  'Hola!',
  'Ciao!'
]
/***
 * =============================
 *  WALKERS CONFIGURATIONS
 * =============================
 */
const folder1 = gui.addFolder('Walkers')
export const walkerConfigurations = {
  debug: false,
  addWalker: () => {
    Walker.create(World.instance)
  },
  removeWalker: () => {
    Walker.removeWalker(Walker.walkers.length - 1)
  },
  createSpeechBubble: () => {
    if (Walker.focusedWalker) {
      if (Walker.focusedWalker) {
        const speechBubble = new SpeechBubble('. . .')
        Walker.focusedWalker.scene.add(speechBubble.getSprite())
        speechBubble.followObject(Walker.focusedWalker.object)
        Walker.focusedWalker.speechBubble = speechBubble
      }
    }
  },
  focusedWalker: 0,
  wearableId: '0',
  rotationX: 0,
  rotationY: 0,
  rotationZ: 0
}

const onToggleDebug = (value: boolean) => {
  Walker.toggleDebug()
}

const onHandleWearableChange = (label: 'x' | 'y' | 'z') => (value: number) => {
  if (Walker.focusedWalker) {
    const id = parseInt(walkerConfigurations.wearableId)
    if (isNaN(id)) return

    const nudgeRot = new Euler()
    nudgeRot[label] = value
    const wearable = Wearable.roots[id as keyof typeof Wearable.roots]
    if (wearable) {
      wearable.rotation.x = nudgeRot.x
      wearable.rotation.y = nudgeRot.y
      wearable.rotation.z = nudgeRot.z
      applyTransforms(wearable)
    }
  }
}

folder1.add(walkerConfigurations, 'debug').name('Debug').onChange(onToggleDebug)
folder1.add(walkerConfigurations, 'addWalker').name('Add Walker')
folder1.add(walkerConfigurations, 'removeWalker').name('Remove Walker')
folder1
  .add(walkerConfigurations, 'createSpeechBubble')
  .name('Create Speech Bubble')
folder1
  .add(walkerConfigurations, 'focusedWalker')
  .name('Focused Walker')
  .listen()
  .disable()
folder1.add(walkerConfigurations, 'wearableId').name('Wearable ID').min(1)
const folderRotation = folder1.addFolder('Rotation')
folderRotation
  .add(walkerConfigurations, 'rotationX')
  .name('X')
  .onFinishChange(onHandleWearableChange('x'))
folderRotation
  .add(walkerConfigurations, 'rotationY')
  .name('Y')
  .onFinishChange(onHandleWearableChange('y'))
folderRotation
  .add(walkerConfigurations, 'rotationZ')
  .name('Z')
  .onFinishChange(onHandleWearableChange('z'))
folder1.open()

/**
 * Available animation states for characters
 */
export enum CharacterState {
  IDLE = 'Idle',
  WAVING = 'Waving',
  WALKING = 'Walking',
  WALKINGWITH = "Walkingwith",
  SITTING = 'Sitting',
  TALKING = 'Talking',
  /** Built in code: lib/animations/proceduralClips.ts */
  SITTING_CHAIR = 'SittingChair',
  LOUNGING = 'Lounging',
  FISHING = 'Fishing',
  FISHING_CAST = 'FishingCast',
  FISHING_CATCH = 'FishingCatch',
  BINOCULARS = 'Binoculars'
}

const states: Record<CharacterState, { duration?: number; loop: boolean }> = {
  [CharacterState.IDLE]: {
    duration: 1.5,
    loop: true
  },
  [CharacterState.WAVING]: {
    loop: false
  },
  [CharacterState.WALKING]: {
    loop: true
  },
  [CharacterState.WALKINGWITH]: {
    loop: true
  },
  [CharacterState.SITTING]: {
    duration: 5,
    loop: true
  },
  [CharacterState.TALKING]: {
    duration: 1.5,
    loop: true
  },
  [CharacterState.SITTING_CHAIR]: { loop: true },
  [CharacterState.LOUNGING]: { loop: true },
  [CharacterState.FISHING]: { loop: true },
  [CharacterState.FISHING_CAST]: { loop: false },
  [CharacterState.FISHING_CATCH]: { loop: false },
  [CharacterState.BINOCULARS]: { loop: true }
}
type WalkerMetaInfo = {
  name: string
  talkative: boolean
  laziness: number
  tokenId: number
  speed: number
  image_url: string
  color: number
  creator: string
  description: string
  /** Set for Skybuds loaded from the chain: where to read image_url from when it is empty. */
  chain?: 'base' | 'testnet'
  /** When the token was minted (from the API), used for birthdays */
  mintedAt?: Date | null
}

type GoToOptions = {
  /** How close counts as arrived */
  radius?: number
  /** Seconds before giving up (default: from the distance and speed) */
  timeout?: number
  /** Called once: true on arrival, false when the walker gave up */
  onDone?: (arrived: boolean) => void
}

type walkerParams = {
  cube: Object3D
  mesh: SkinnedMesh
  direction: Vector3
  walkerMeta: WalkerMetaInfo
  boundingBox: Box3 | null
  walkerInfo?: WalkerMetaInfo
}

const mouse = new Vector2()

export class Walker {
  static size = 0.5 //overwritten
  static rootBoundingBox = new Box3()
  static scale = 0.3
  static walkers: Walker[] = []
  static rootCharacter: Object3D = null!
  static loaderManager: LoadingManager = new LoadingManager()
  static gltfLoader: GLTFLoader = new GLTFLoader(this.loaderManager)
  static clickRayCast: Raycaster = new Raycaster()
  static events: EventEmitter = new EventEmitter()
  static frustrum: Frustum = new Frustum()
  id: number
  object: Object3D
  mesh: SkinnedMesh
  direction: Vector3
  paused: boolean = false
  boundingBox: Box3 | null
  raycaster: Raycaster = new Raycaster()
  currentState: CharacterState = CharacterState.WALKING
  lastConversationTime = Date.now()

  walkerInfo: WalkerMetaInfo = {
    name: 'Skybud #000',
    color: Math.random() * 0xffffff,
    tokenId: 0,
    talkative: true,
    laziness: 0.2,
    speed: 0.1,
    image_url: '',
    creator: 'unknown',
    description: 'A Skybud'
  }

  collisionRayCasters = [new Raycaster(), new Raycaster()]
  collisionMesh: Mesh

  hatWearables: Record<string, Wearable> | null = null
  handheldLantern: HandheldLantern
  partyHat: PartyHat | null = null
  /** Carried while fishing (IslandLife) */
  fishingRod: FishingRod | null = null
  binoculars: Binoculars | null = null
  /** Out of sight (e.g. inside the lighthouse): not drawn, wearables included, and holding still */
  concealed = false
  /** Walking in a straight line to a point, ignoring obstacles and the ground (see walkStraight) */
  private straightTo: { target: Vector3; onDone: (() => void) | null } | null = null

  /**
   * Routine control, driven by IslandLife: a point to walk to, and a pose to
   * hold once there (sitting by the campfire, waiting under a tree...)
   */
  goal: Vector3 | null = null
  private goalRadius = 0.06
  private goalTimeLeft = 0
  private goalDone: ((arrived: boolean) => void) | null = null
  /** Seconds left walking sideways around an obstacle before steering to the goal again */
  private avoidTime = 0
  private avoidSide = 1
  heldPose: CharacterState | null = null
  /** While holding a seated pose: where the Skybud's bottom rests (world space) */
  private seat: Vector3 | null = null
  /** Where the Skybud climbed onto its seat from: it hops back down there */
  private seatFrom: Vector3 | null = null
  /** Set while hopping down from a seat; nothing else moves the Skybud meanwhile */
  private dismountTo: Vector3 | null = null
  /** Multiplies the walking speed (hurrying out of the rain, trudging in snow) */
  speedFactor = 1
  static collisionMaterial = new MeshStandardMaterial({
    color: 0xff0000,
    visible: false,
    transparent: true,
    opacity: 0.5
  })

  debugRayCaster: Raycaster = new Raycaster()

  static animationManager: AnimationManager = new AnimationManager()

  rngInterval: NodeJS.Timeout | null = null
  static THINK_INTERVAL = 1 / 15
  private static nextId = 0
  private thinkTimer = Math.random() * Walker.THINK_INTERVAL
  private _sittingRNG = 0.5

  constructor(
    public world: World,
    props: walkerParams
  ) {
    // Unique for the session: walkers.length would repeat after a removal
    this.id = Walker.nextId++

    this.object = props.cube
    this.mesh = props.mesh
    this.direction = props.direction
    this.walkerInfo = props.walkerMeta
    this.boundingBox = props.boundingBox

    this.raycaster.far = 2
    this.directionHelper.visible = false
    this.collision1Helper.visible = false
    this.collision2Helper.visible = false
    // this.directionHelper.rotateOnAxis(new Vector3(0,1,0),Math.PI)
    this.object.add(this.directionHelper)
    this.object.add(this.collision1Helper)
    this.object.add(this.collision2Helper)
    // generate box geometry for collision detection; use boundingbox
    const geomData = {
      width: this.boundingBox!.max.x - this.boundingBox!.min.x,
      height: this.boundingBox!.max.y - this.boundingBox!.min.y,
      depth: this.boundingBox!.max.z - this.boundingBox!.min.z
    }
    geomData.width = ((geomData.width * 1) / Walker.scale) * 10
    geomData.height = ((geomData.height * 1) / Walker.scale) * 10
    geomData.depth = ((geomData.depth * 1) / Walker.scale) * 10
    const geometry = new BoxGeometry(
      geomData.width,
      geomData.height,
      geomData.depth
    )
    const collisionMaterial = Walker.collisionMaterial

    this.collisionMesh = new Mesh(geometry, collisionMaterial)
    this.collisionMesh.frustumCulled = false

    this.collisionMesh.position.set(0, 1, 0)
    ;(this.collisionMesh as any).walker = this

    // this.collisionMesh.rotation.copy(this.mesh.rotation)
    this.object.add(this.collisionMesh)
    this.collisionMesh.updateMatrixWorld(true)
    this.collisionMesh.updateMatrix()

    Walker.animationManager.addCharacter(this, this.currentState, {
      speed: this.speed
    })

    this.handheldLantern = new HandheldLantern(this.scene, this)

    this.updateBoundingBox()

    this.rngInterval = setInterval(() => {
      const stdVariation = 0.15 + this.walkerInfo.laziness * 0.2
      this._sittingRNG = gaussianRandom(0.5, stdVariation)
    }, 2000)
  }

  get isMinted() {
    return this.walkerInfo.tokenId > 0
  }

  get speed() {
    return this.walkerInfo.speed
  }

  /** Actual walking speed in units per second */
  get walkSpeed() {
    // Very slow Skybuds still get somewhere when they have a destination
    const base = this.goal ? Math.max(this.speed, 0.12) : this.speed
    return base * this.speedFactor
  }

  /** Walks to a point, avoiding obstacles. Replaces any previous goal. */
  goTo(target: Vector3, options: GoToOptions = {}) {
    this.cancelGoal()
    this.releasePose()
    this.goal = target.clone()
    this.goalRadius = options.radius ?? 0.06
    const distance = Math.hypot(
      target.x - this.object.position.x,
      target.z - this.object.position.z
    )
    this.goalTimeLeft =
      options.timeout ?? Math.min(150, 15 + (distance / this.walkSpeed) * 2)
    this.goalDone = options.onDone ?? null
    this.avoidTime = 0
    this.avoidSide = Math.random() < 0.5 ? 1 : -1
  }

  /** Stops heading for the goal without calling its callback */
  cancelGoal() {
    this.goal = null
    this.goalDone = null
    this.straightTo = null
  }

  /**
   * Walks in a straight line to `target` (y included), through obstacles and
   * off the ground: for short scripted moves the path-finding can't do, like
   * stepping into the lighthouse door or along its gallery. Replaces any goal
   * or held pose; `onDone` is called on arrival (not if interrupted).
   */
  walkStraight(target: Vector3, onDone?: () => void) {
    this.cancelGoal()
    this.releasePose()
    this.dismountTo = null
    this.stateQueue.length = 0
    this.currentStateDuration = 0
    this.straightTo = { target: target.clone(), onDone: onDone ?? null }
    if (this.currentState !== CharacterState.WALKING) {
      this.currentState = CharacterState.WALKING
      Walker.animationManager.setCharacterState(this, CharacterState.WALKING, 0.4)
    }
  }

  private stepStraight(deltaTime: number) {
    const { target } = this.straightTo!
    const p = this.object.position
    const dx = target.x - p.x
    const dz = target.z - p.z
    const distance = Math.hypot(dx, dz)
    const step = Math.max(this.speed, 0.12) * this.speedFactor * deltaTime
    if (distance <= step) {
      p.copy(target)
      const done = this.straightTo!.onDone
      this.straightTo = null
      this.updateBoundingBox()
      done?.()
      return
    }
    p.x += (dx / distance) * step
    p.z += (dz / distance) * step
    p.y += (target.y - p.y) * Math.min(1, step / distance)
    this.direction.set(dx / distance, 0, dz / distance)
    this.turnTowardsDirection(deltaTime)
    this.updateBoundingBox()
  }

  /** Hides the Skybud (and everything it wears) or shows it again */
  conceal(hidden: boolean) {
    this.concealed = hidden
    this.object.visible = !hidden
    if (hidden) this.clearSpeech()
  }

  /** Moves the Skybud somewhere at once (no hop down from a seat) */
  teleport(position: Vector3) {
    this.object.position.copy(position)
    this.dismountTo = null
    this.seat = null
    this.updateBoundingBox()
  }

  private finishGoal(arrived: boolean) {
    const done = this.goalDone
    this.goal = null
    this.goalDone = null
    done?.(arrived)
  }

  /**
   * Stays in a looping pose (until releasePose), optionally turning toward a
   * point. With `seat` (the top of a bench or chair, world space) the Skybud
   * hops up so its bottom rests there; use it with SITTING_CHAIR.
   */
  holdPose(state: CharacterState, facing?: Vector3, seat?: Vector3) {
    this.cancelGoal()
    this.stateQueue.length = 0
    this.currentStateDuration = 0
    this.heldPose = state
    if (seat) {
      // Climbing up from the ground (not when switching poses on the same seat)
      if (!this.seat || this.dismountTo) this.seatFrom = (this.dismountTo ?? this.object.position).clone()
      this.dismountTo = null
    } else if (this.seat) {
      this.dismountTo = this.seatFrom
    }
    this.seat = seat ? seat.clone() : null
    if (facing) this.faceTowards(facing)
    if (this.currentState !== state) {
      this.currentState = state
      Walker.animationManager.setCharacterState(
        this,
        state,
        state === CharacterState.SITTING ||
          state === CharacterState.SITTING_CHAIR ||
          state === CharacterState.LOUNGING
          ? 1.2
          : 0.5
      )
    }
  }

  /** Where this Skybud is sitting (top of a bench or chair), if it is */
  get seatedAt(): Vector3 | null {
    return this.seat
  }

  /** Hops back down to where it climbed up from */
  private stepDown(deltaTime: number) {
    const target = this.dismountTo!
    const p = this.object.position
    // A hop is short: if the Skybud was moved meanwhile, just carry on from here
    if (p.distanceToSquared(target) > 0.3 * 0.3) {
      this.dismountTo = null
      return
    }
    const k = 1 - Math.exp(-9 * deltaTime)
    p.lerp(target, k)
    this.updateBoundingBox()
    if (p.distanceToSquared(target) < 0.004 * 0.004) {
      p.copy(target)
      this.dismountTo = null
    }
  }

  /** Eases onto the seat: the origin goes below the seat by the pose's seat height */
  private settleOnSeat(deltaTime: number) {
    const seat = this.seat!
    const k = 1 - Math.exp(-6 * deltaTime)
    const p = this.object.position
    p.x += (seat.x - p.x) * k
    p.z += (seat.z - p.z) * k
    p.y += (seat.y - SEAT_HEIGHT * this.object.scale.y - p.y) * k
    this.updateBoundingBox()
  }

  releasePose() {
    if (!this.heldPose) return
    this.heldPose = null
    if (this.seat) this.dismountTo = this.seatFrom
    this.seat = null
    // Anything queued while holding plays next
    this.currentStateDuration = 0
    this.currentState = CharacterState.WALKING
    Walker.animationManager.setCharacterState(this, CharacterState.WALKING, 0.6)
  }

  /** Sets the direction to face (and walk) toward a world point */
  faceTowards(point: Vector3) {
    const dx = point.x - this.object.position.x
    const dz = point.z - this.object.position.z
    const length = Math.hypot(dx, dz)
    if (length < 1e-4) return
    this.direction.set(dx / length, 0, dz / length)
  }

  /** Free to react to something (not holding a pose, not mid-conversation...) */
  get isAvailable() {
    return (
      !this.paused &&
      !this.concealed &&
      !this.straightTo &&
      !this.heldPose &&
      this.currentState === CharacterState.WALKING &&
      this.stateQueue.length === 0
    )
  }

  /** Stops to wave toward a point (a shooting star, the airship, a friend) */
  waveAt(point?: Vector3) {
    if (!this.isAvailable) return false
    if (point) this.faceTowards(point)
    // A short wave: the full clip is almost 5 seconds
    this.addStateToQueue(CharacterState.WAVING, { duration: 2.6, loop: false }, true)
    return true
  }

  /** Shows a speech bubble for a few seconds */
  say(text: string, seconds = 3) {
    this.clearSpeech()
    const bubble = new SpeechBubble(text)
    this.scene.add(bubble.getSprite())
    bubble.followObject(this.object)
    this.speechBubble = bubble
    setTimeout(() => {
      if (this.speechBubble === bubble) this.clearSpeech()
    }, seconds * 1000)
  }

  private clearSpeech() {
    if (!this.speechBubble) return
    this.scene.remove(this.speechBubble.getSprite())
    this.speechBubble.dispose()
    this.speechBubble = null
  }

  /** Turns smoothly toward `direction` (also while standing still) */
  private turnTowardsDirection(deltaTime: number) {
    const targetAngle = Math.atan2(this.direction.x, this.direction.z)
    let diff = targetAngle - this.object.rotation.y
    diff = Math.atan2(Math.sin(diff), Math.cos(diff))
    this.object.rotation.y += diff * (1 - Math.exp(-8 * deltaTime))
  }

  static hideAllWalkers(except: Walker[]) {
    Walker.walkers.forEach((walker) => {
      if (except.includes(walker)) return
      walker.object.visible = false
    })
  }

  static showAllWalkers() {
    Walker.walkers.forEach((walker) => {
      walker.object.visible = !walker.concealed
    })
  }

  updateSpeed(speed: number) {
    this.walkerInfo.speed = speed
    Walker.animationManager.updateSpeed(this, speed)
  }

  /** Camera distance and look-at height for the Skybud close-up */
  static FOCUS_DISTANCE = 0.8
  static async focusWalker(walker: Walker) {
    const world = World.instance
    const camera = world.camera as PerspectiveCamera

    this.focusedWalker = walker

    // Glide over to the Skybud and keep following it while it walks.
    // Hold still while it is paused (e.g. moved away for the mint screenshot).
    const lookAtHeight = Walker.size / 2
    world.cameraRig.followTarget(
      (out) => {
        if (!walker.object || walker.paused) return false
        out.copy(walker.object.position)
        out.y += lookAtHeight
        return true
      },
      {
        distance: Walker.FOCUS_DISTANCE,
        // A slightly raised, three-quarter view, whatever angle we came from
        polar: MathUtils.clamp(
          new Spherical()
            .setFromVector3(camera.position.clone().sub(world.controls.target))
            .phi,
          1.05,
          1.4
        ),
        duration: 1.4
      }
    )

    // Make the walker face where the camera will end up (the azimuth is kept),
    // unless it is busy in a pose (lounging, fishing...): it stays as it is
    if (!walker.heldPose) {
      const direction = new Vector3(
        camera.position.x - world.controls.target.x,
        0,
        camera.position.z - world.controls.target.z
      ).normalize()
      walker.direction.copy(direction)
    }

    Walker.events.emit('walkerSelected', walker)
  }

  static focusedWalker: Walker | null = null
  static async pickFromMouseClick(mouseX: number, mouseY: number) {
    mouse.x = mouseX
    mouse.y = mouseY

    // Check if a walker is already focused
    if (this.focusedWalker) return

    const camera = World.instance.camera as PerspectiveCamera
    Walker.clickRayCast.setFromCamera(mouse, camera)
    const intersects = Walker.clickRayCast.intersectObjects(
      Walker.walkers.map((walker) => walker.collisionMesh),
      false
    )
    if (intersects.length > 0) {
      const walker = (intersects[0].object as any).walker as Walker
      this.focusWalker(walker)
    }
  }

  static async unFocusWalker() {
    if (this.focusedWalker) {
      this.focusedWalker = null
      this.events.emit('walkerUnselected')
      // Glide back out to the island view: same angle around the island as
      // now, initial height and distance
      const camera = World.instance.camera
      const islandTarget = camera.userData.controlTarget as Vector3
      const initOffset = (camera.userData.initPosition as Vector3)
        .clone()
        .sub(islandTarget)
      const initView = new Spherical().setFromVector3(initOffset)
      await World.instance.cameraRig.moveTo(islandTarget, {
        distance: initView.radius,
        polar: initView.phi,
        duration: 1.8
      })
    }
  }

  static isDebug = false
  directionHelper: ArrowHelper = new ArrowHelper(
    this.raycaster.ray.direction,
    new Vector3(0, 1, 0),
    5,
    0xff0000
  )
  collision1Helper: ArrowHelper = new ArrowHelper(
    new Vector3(0, 1, 0),
    new Vector3(0, 1, 0),
    2.5,
    0xffff00
  )
  collision2Helper: ArrowHelper = new ArrowHelper(
    new Vector3(0, 1, 0),
    new Vector3(0, 1, 0),
    2.5,
    0x00ff00
  )
  static toggleDebug() {
    this.isDebug = walkerConfigurations.debug
    Walker.collisionMaterial.visible = walkerConfigurations.debug
    Walker.walkers.forEach((walker) => {
      walker.directionHelper!.visible = walkerConfigurations.debug
    })
  }

  get scene() {
    return this.world.scene as Scene
  }

  private static resolveReady: () => void = () => {}
  /**
   * Resolves once Character.glb is loaded and walkers can be created.
   * Await it before calling Walker.create from anything that can run early
   * (e.g. API data arriving before the model).
   */
  static ready: Promise<void> = new Promise<void>((resolve) => {
    Walker.resolveReady = resolve
  })

  static async loadRoot(sceneRoot: Scene) {
    const assets = await Walker.gltfLoader.loadAsync('/assets/Character.glb')

    const newObjects = SkeletonUtils.clone(assets.scene)
    newObjects.frustumCulled = false
    // newObjects.position.set(0, -2, 0)

    newObjects.traverse((child) => {
      if ((child as SkinnedMesh).isSkinnedMesh) {
        child.name = 'character'
      }
    })

    // Store animations
    this.animationManager.setGLTFAnimations(assets)

    const skinnedMesh = newObjects.getObjectByName('character') as Object3D
    if (skinnedMesh) {
      const newParent = skinnedMesh.parent as Object3D
      newParent.scale.set(this.scale, this.scale, this.scale)
      newParent.updateMatrix()
      newParent.updateWorldMatrix(true, true)
      newParent.applyMatrix4(newParent.matrix)
      const bb = Walker.rootBoundingBox.setFromObject(skinnedMesh)
      Walker.rootBoundingBox = bb
      Walker.size = bb.max.y - bb.min.y
      Walker.rootCharacter = newParent
      sceneRoot.add(newParent)
      Walker.resolveReady()
    }
  }

  private static frameCounter = 0
  private animationDelta = 0
  private inView = true

  static updateWalkers(deltaTime: number, frustrum: Frustum): void {
    if (Walker.walkers.length === 0) return
    if (worldParameters.paused) return
    Walker.frameCounter++
    const cameraPosition = World.instance?.camera.position
    // Update each walker
    this.walkers.forEach((walker) => {
      walker.inView = walker.isInFrustum(frustrum)
      // Off-screen Skybuds are frozen, unless they are on their way somewhere
      // (the campfire, shelter): they must still arrive
      if (!walker.inView && !walker.goal && !walker.straightTo) return
      walker.update(deltaTime)
    })
    Walker.animationManager.characterDataMap.forEach(
      (characterData, walker) => {
        if (!walker.inView) return
        // Animation LOD: far away Skybuds are a few pixels tall, animating
        // them at 20-30fps is invisible and saves most of the mixer cost
        walker.animationDelta += deltaTime
        let step = 1
        if (cameraPosition && Walker.focusedWalker !== walker) {
          const d2 = walker.object.position.distanceToSquared(cameraPosition)
          step = d2 < 100 ? 1 : d2 < 400 ? 2 : 3
        }
        if ((Walker.frameCounter + walker.id) % step !== 0) return
        characterData.mixer.update(walker.animationDelta)
        walker.animationDelta = 0
      }
    )
  }

  /**
   * Runs after the scene's world matrices are up to date (bones included),
   * so attached props don't each have to recompute their bone chain.
   */
  static updateAttachments(): void {
    this.walkers.forEach((walker) => {
      if (!walker.inView) return
      walker.handheldLantern.update(true)
      walker.partyHat?.update()
      walker.fishingRod?.update()
      walker.binoculars?.update()
    })
  }

  /** Cheap frustum-culling box around the walker (no hierarchy traversal) */
  private updateBoundingBox() {
    if (!this.boundingBox) return
    const p = this.object.position
    const r = Math.max(0.3, Walker.size)
    this.boundingBox.min.set(p.x - r, p.y - 0.05, p.z - r)
    this.boundingBox.max.set(p.x + r, p.y + r * 2, p.z + r)
  }

  private static _obstacles: Mesh[] = []
  private static _nearbyWalkers: Mesh[] = []
  private static _rayStart = new Vector3()
  private static _rayDirection = new Vector3()

  static setWalkerState(index: number, state: CharacterState) {
    if (this.walkers[index]) {
      this.walkers[index].currentState = state
    }
  }

  get otherWalkers() {
    return Walker.walkers
      .map((walker) => walker)
      .filter((walker) => walker !== this)
  }

  getBone(boneName: string): Bone | undefined {
    const bone = this.mesh.skeleton.getBoneByName(boneName)
    return bone
  }

  speechBubble: SpeechBubble | null = null

  update(deltaTime: number) {


    if (this.speechBubble) {
      this.speechBubble.followObject(this.object)
    }
    if (this.paused || this.concealed) return
    if (this.straightTo) {
      this.stepStraight(deltaTime)
      return
    }
    if (this.dismountTo) {
      this.stepDown(deltaTime)
      this.turnTowardsDirection(deltaTime)
      return
    }
    if (this.heldPose) {
      this.turnTowardsDirection(deltaTime)
      if (this.seat) this.settleOnSeat(deltaTime)
      return
    }
    if (
      this.currentState == CharacterState.TALKING ||
      this.currentState == CharacterState.SITTING ||
      this.currentState == CharacterState.WAVING
    ) {
      this.turnTowardsDirection(deltaTime)
      this.updateState()
      return
    }

    if (this.goal && this.steerToGoal(deltaTime)) return


    // Calculate new position based on direction and speed
    const newPosition = this.object.position
      .clone()
      .add(this.direction.clone().multiplyScalar(this.walkSpeed * deltaTime))

    // Height of the ground at that point (cached raycasts, see World.getGroundHeight)
    const groundY = this.world.getGroundHeight(newPosition.x, newPosition.z)

    if (Walker.isDebug) this.directionHelper.setDirection(this.direction)

    if (groundY !== null) {
      // Found surface point, update y position (hopping down from a seat
      // over a few frames instead of snapping)
      const above = this.object.position.y - groundY
      newPosition.y = above > 0.003 ? groundY + above * Math.exp(-12 * deltaTime) : groundY

      // Update cube position
      this.object.position.copy(newPosition)

      // Turn smoothly toward the walking direction instead of snapping
      this.turnTowardsDirection(deltaTime)

      this.thinkTimer -= deltaTime
      if (this.thinkTimer <= 0) {
        const interval = Walker.THINK_INTERVAL - this.thinkTimer
        this.thinkTimer = Walker.THINK_INTERVAL
        if (this.lookAhead(interval)) return
      }
    } else if (this.goal) {
      // The destination can't be reached on foot
      this.finishGoal(false)
    } else {
      // No surface found, change direction
      this.changeWalkerDirection()
    }

    if (this.goal) {
      // Heading somewhere: no wandering, bounds or random naps
      this.updateState()
      return
    }

    // Check if walker is outside island bounds
    if (this.isOutsideBounds()) {
      this.changeWalkerDirection()
    }

    // Randomly change direction occasionally
    let num = gaussianRandom(0.5, 0.15)
    if (num < 0.005 && Math.random() < deltaTime * 30) {
      this.changeWalkerDirection()
    }

    // Take into account laziness modifier (which is a value between 0 and 1)
    if (this._sittingRNG < 0.1) {
      this._sittingRNG = 1 // avoid too many repetitions
      if (this.currentState == CharacterState.WALKING) {
        const duration = 5
        this.addStateToQueue(CharacterState.SITTING, {
          duration: duration,
          loop: false
        })
      }
    }

    this.updateState()
  }

  /**
   * Points the walker at its goal (or around an obstacle in the way).
   * @returns true when the goal was just reached or given up on
   */
  private steerToGoal(deltaTime: number): boolean {
    const goal = this.goal!
    const position = this.object.position
    const dx = goal.x - position.x
    const dz = goal.z - position.z
    const distance = Math.hypot(dx, dz)
    if (distance <= this.goalRadius) {
      this.finishGoal(true)
      return true
    }
    this.goalTimeLeft -= deltaTime
    if (this.goalTimeLeft <= 0) {
      this.finishGoal(false)
      return true
    }
    if (this.avoidTime > 0) {
      this.avoidTime -= deltaTime
    } else {
      this.direction.set(dx / distance, 0, dz / distance)
    }
    return false
  }

  /** Walks sideways for a moment to get around whatever is between us and the goal */
  private sidestep() {
    const goal = this.goal!
    const dx = goal.x - this.object.position.x
    const dz = goal.z - this.object.position.z
    const length = Math.hypot(dx, dz) || 1
    // Perpendicular to the goal direction, tilted slightly forward
    this.direction
      .set(-dz * this.avoidSide + dx * 0.3, 0, dx * this.avoidSide + dz * 0.3)
      .divideScalar(length)
      .normalize()
    this.avoidTime = 0.5
    // Keep trying the same side, but flip now and then in case it is a dead end
    if (Math.random() < 0.15) this.avoidSide *= -1
  }

  /**
   * Raycasts ahead for obstacles and other walkers. This is the expensive part
   * of a walker's update, so it runs ~15 times a second (staggered between
   * walkers) rather than every rendered frame.
   * @returns true when the rest of this frame's update should be skipped
   */
  private lookAhead(interval: number): boolean {
    // Update bounding box (used for frustum culling)
    this.updateBoundingBox()

    const collisions = []
    const collisionWithOtherWalker: Object3D[] = []
    const position = this.object.position

    // Only raycast against what is actually close: the rays are 0.25 long
    const obstacles = this.world.getObstaclesNear(position, 0.4, Walker._obstacles)
    const otherWalkers = Walker._nearbyWalkers
    otherWalkers.length = 0
    for (const walker of Walker.walkers) {
      if (walker === this) continue
      if (walker.object.position.distanceToSquared(position) < 0.6 * 0.6) {
        otherWalkers.push(walker.collisionMesh)
      }
    }
    if (obstacles.length === 0 && otherWalkers.length === 0) return false

    this.collisionRayCasters.forEach((raycaster, index) => {
      raycaster.far = 0.25
      // set raycaster origin and direction, but set one raycaster go toward the front-left and the other go toward the front-right of the walker
      const offset = index == 0 ? 0.15 : -0.15 // Adjust the offset for left or right
      const rayStart = Walker._rayStart.copy(position)
      rayStart.y += 0.1
      const rayDirection = Walker._rayDirection.set(
        this.direction.x + offset * Math.sin(this.direction.y),
        0,
        this.direction.z + offset * Math.cos(this.direction.y)
      ).normalize()
      raycaster.set(rayStart, rayDirection)

      /**
       * Debugging
       */
      if (Walker.isDebug) {
        if (index == 0) {
          this.collision1Helper.setDirection(rayDirection)
        } else {
          this.collision2Helper.setDirection(rayDirection)
        }
      }

      if (obstacles.length > 0) {
        const collisionIntersects = raycaster.intersectObjects(obstacles, false)
        if (collisionIntersects.length > 0) {
          collisions.push(collisionIntersects[0])
        }
      }

      if (otherWalkers.length > 0) {
        const collisionWithOtherWalkers =
          raycaster.intersectObjects(otherWalkers, false)
        if (collisionWithOtherWalkers.length > 0) {
          collisionWithOtherWalker.push(collisionWithOtherWalkers[0].object)
        }
      }
    })

    if (collisionWithOtherWalker.length > 0) {
      if (isViewMode) return true // in view mode, we dont want to trigger conversations
      if (!this.world.dayNightCycle.isDay) return true // at night time, we dont want to trigger conversations
      // Same odds per second as the old fixed 30Hz timer (0.5 per tick)
      if (Math.random() < 1 - Math.pow(0.5, interval * 30)) {
        let otherWalker: Walker = (collisionWithOtherWalker[0] as any).walker

        if (
          otherWalker.currentState == CharacterState.SITTING ||
          otherWalker.heldPose
        ) {
          // ignore if sitting
          return true
        }

        // For 5 seconds, don't re-play a conversation - to avoid spam
        if (
          this.lastConversationTime + 10000 < Date.now() &&
          otherWalker.lastConversationTime + 10000 < Date.now()
        ) {
          this.converseWithWalker(otherWalker)
        }
      }
    }

    if (collisions.length > 0) {
      if (this.goal) {
        // Close to the goal, the goal itself is often next to a prop
        // (campfire stones, a tree trunk): just go for it
        const near =
          Math.hypot(this.goal.x - position.x, this.goal.z - position.z) < 0.3
        if (!near) this.sidestep()
      } else {
        this.changeWalkerDirection()
      }
    }
    return false
  }

  private converseWithWalker(otherWalker: Walker) {
    const showBubbles = () => {
      // Create speech bubble and add to scene
      const randomHello1 =
        conversationalHellos[
          Math.floor(Math.random() * conversationalHellos.length)
        ]
      const speechBubble1 = new SpeechBubble(randomHello1)
      this.scene.add(speechBubble1.getSprite())
      this.speechBubble = speechBubble1

      const randomHello2 =
        conversationalHellos[
          Math.floor(Math.random() * conversationalHellos.length)
        ]
      const speechBubble2 = new SpeechBubble(randomHello2)
      this.scene.add(speechBubble2.getSprite())
      otherWalker.speechBubble = speechBubble2
      speechBubble2.followObject(otherWalker.object)
      setTimeout(() => {
        if (this.speechBubble) {
          this.scene.remove(this.speechBubble.getSprite())
          this.speechBubble?.dispose()
          this.speechBubble = null
        }
        if (otherWalker.speechBubble) {
          this.scene.remove(otherWalker.speechBubble.getSprite())
          otherWalker.speechBubble?.dispose()
          otherWalker.speechBubble = null
        }
      }, 3000)
    }

    if (!this.hasState(CharacterState.TALKING)) {
      // Character isnt expected to be talking already, so play a conversation
      this.addStateToQueue(CharacterState.TALKING, {
        duration: 4,
        loop: false
      })
      showBubbles()
      if (otherWalker) {
        // Apply the same state to the other walker
        otherWalker.lastConversationTime = Date.now()
        otherWalker.addStateToQueue(CharacterState.TALKING, {
          duration: 4,
          loop: false
        })
        const faceWalker = this.object.position
          .clone()
          .sub(otherWalker.object.position)
          .normalize()
        faceWalker.y = 0
        otherWalker.changeWalkerDirection(faceWalker)
      }
    }
  }

  hasState(state: CharacterState) {
    return this.stateQueue.some((item) => item.state === state)
  }

  forceUpdateWearables() {
    if (this.hatWearables && Object.keys(this.hatWearables).length > 0) {
      for (const key in this.hatWearables) {
        this.hatWearables[key].update()
      }
    }
  }

  stateQueue: { state: CharacterState; duration?: number; loop?: boolean }[] =
    []
  addStateToQueue(
    state: CharacterState,
    options?: { duration?: number; loop?: boolean },
    force?: boolean
  ) {
    const duration = options?.duration || states[state].duration || 0
    const loop = options?.loop || states[state].loop || false

    if (force) {
      this.stateQueue.unshift({ state, duration, loop })
    } else {
      if(this.stateQueue.findIndex((item)=>item.state == state) > -1){
        console.log('State already in queue, skipping')
        // If the state already exists in the queue, do nothing
        return
      }
      this.stateQueue.push({ state, duration, loop })
    }
  }

  private isInFrustum(frustrum: Frustum): boolean {
    const intersects = frustrum.intersectsBox(this.boundingBox!)
    return intersects
  }

  currentStateDuration = 0
  private updateState() {
    if (this.currentStateDuration > 0) {
      return
    }
    if (this.stateQueue.length > 0) {
      const prevState = this.currentState

      if (this.stateQueue[0].state === prevState) {
        // If the next state in the queue is the same as the current state, remove it from the queue
        this.stateQueue.shift()
        return
      }

      const nextState = this.stateQueue.shift()
      if (!nextState) return

      this.currentState = nextState.state
      let blendSpeed = 0.9 * this.speed
      if (nextState.state == CharacterState.SITTING) {
        blendSpeed = 1.2
      }
      Walker.animationManager.setCharacterState(
        this,
        this.currentState,
        blendSpeed
      )
      if (nextState.state == CharacterState.TALKING) {
        this.lastConversationTime = Date.now()
      }
      if (nextState.duration) {
        this.currentStateDuration = nextState.duration || 0

        this.addStateToQueue(prevState, { duration: 0, loop: true }, true)
        setTimeout(() => {
          this.currentStateDuration = 0
        }, nextState.duration! * 1000)
      } else if (!nextState.loop) {
        const animationDuration = Walker.animationManager.getAnimationDuration(
          nextState.state
        )
        // Hold the state for the length of its clip (without this it ended
        // on the very next frame)
        this.currentStateDuration = animationDuration || 0
        this.addStateToQueue(prevState, { duration: 0, loop: true }, true)
        setTimeout(() => {
          this.currentStateDuration = 0
        }, animationDuration! * 1000)
      }
    }
  }

  private isOutsideBounds(): boolean {
    if (!this.world.innerBoundingBox || !this.boundingBox) return true

    // Shrink island bounds a bit to keep walkers away from edges
    const margin = 1
    const { min, max } = this.world.innerBoundingBox

    // Check if walker is outside shrunk bounds
    const walkerPosition = this.object.position
    return (
      walkerPosition.x < min.x + margin ||
      walkerPosition.x > max.x - margin ||
      walkerPosition.z < min.z + margin ||
      walkerPosition.z > max.z - margin
    )
  }

  private changeWalkerDirection(direction?: Vector3): void {
    // Calculate direction toward center of island
    if (!this.world.innerBoundingBox) return

    if (direction) {
      this.direction.copy(direction)
      return
    }

    const centerX =
      (this.world.innerBoundingBox.max.x + this.world.innerBoundingBox.min.x) /
      2
    const centerZ =
      (this.world.innerBoundingBox.max.z + this.world.innerBoundingBox.min.z) /
      2

    // Vector pointing to center with some randomness
    const toCenterDir = new Vector3(
      centerX - this.object.position.x + (Math.random() * 2 - 1) * 2,
      0,
      centerZ - this.object.position.z + (Math.random() * 2 - 1) * 2
    ).normalize()

    // Blend current direction with direction to center
    this.direction.lerp(toCenterDir, 0.5).normalize()
    // const arrowHelper = new ArrowHelper(this.direction, this.object.position, 1, 0x00ff00);
    // this.world.parent.add(arrowHelper);
  }

  remove() {
    if (this.hatWearables && Object.keys(this.hatWearables).length > 0) {
      for (const key in this.hatWearables) {
        Wearable.dispose(this.hatWearables[key])
        delete this.hatWearables[key]
      }
    }

    if (this.rngInterval) {
      clearInterval(this.rngInterval)
      this.rngInterval = null
    }
    this.clearSpeech()
    this.cancelGoal()
    this.partyHat?.dispose()
    this.partyHat = null
    this.fishingRod?.dispose()
    this.fishingRod = null
    this.binoculars?.dispose()
    this.binoculars = null
    HandheldLantern.dispose(this.handheldLantern)
    ;(this.mesh.material as MeshStandardMaterial).dispose()

    Walker.animationManager.removeCharacter(this)
    this.collisionMesh.removeFromParent()
    this.collisionMesh.geometry.dispose()
    this.collisionMesh.material = null!
    this.object.removeFromParent()
    this.scene.remove(this.object)
    this.boundingBox = null
    this.object = null!
    this.raycaster = null!
  }

  /** Removes a walker from the island (e.g. an unminted Skybud whose creation was cancelled) */
  static destroy(walker: Walker) {
    if (Walker.focusedWalker === walker) Walker.focusedWalker = null
    const index = Walker.walkers.indexOf(walker)
    if (index > -1) Walker.removeWalker(index)
  }

  static removeWalker(index: number) {
    if (this.walkers[index]) {
      this.walkers[index].remove()
      this.walkers.splice(index, 1)
    }
  }

  static create(
    world: World,
    position?: Vector3,
    meta?: Partial<WalkerMetaInfo>,
    focus?: boolean
  ) {
    const walkerMeta: WalkerMetaInfo = {
      name: meta?.name || 'Skybud #000',
      color: meta?.color || Math.random() * 0xffffff,
      tokenId: meta?.tokenId ?? 0,
      talkative: meta?.talkative ?? true,
      laziness: meta?.laziness ?? 0.2,
      speed: meta?.speed ?? parseFloat((0.1 + Math.random() * 0.3).toFixed(2)),
      image_url: meta?.image_url || '',
      creator: meta?.creator || 'unknown',
      description: meta?.description || 'A Skybud',
      chain: meta?.chain,
      mintedAt: meta?.mintedAt ?? null
    }

    const material = new MeshStandardMaterial({
      color: walkerMeta.color,
      roughness: 0.65
    })
    applyRimLight(material)

    const newParent = SkeletonUtils.clone(Walker.rootCharacter)
    newParent.name = 'walker_parent'
    newParent.frustumCulled = false
    const newMeshName = 'character_clone-' + Math.random()
    newParent.traverse((child) => {
      if ((child as SkinnedMesh).isSkinnedMesh) {
        child.name = newMeshName
        child.frustumCulled = false
        child.castShadow = true
        child.receiveShadow = false
      }
    })

    const mesh = newParent.getObjectByName(newMeshName) as SkinnedMesh

    mesh.material = material
    mesh.castShadow = true

    // Use provided position or generate random one
    const walkerPosition = position || world.getRandomPositionOnIsland()

    newParent.position.copy(walkerPosition)

    // Random direction
    const angle = Math.random() * Math.PI * 2 // Random angle between 0 and 2π
    const direction = new Vector3(Math.cos(angle), 0, Math.sin(angle))

    let bb = new Box3().setFromObject(mesh)

    // Create walker
    const walker: walkerParams = {
      cube: newParent,
      mesh: mesh,
      direction,
      walkerMeta: walkerMeta,
      boundingBox: bb
    }
    const walkerInstance = new Walker(world, walker)
    this.walkers.push(walkerInstance)
    world.scene.add(newParent)
    return walkerInstance
  }
}
