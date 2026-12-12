import { useViewContext } from '../store/ViewContext'
import {
  ArrowHelper,
  Box3,
  Box3Helper,
  Color,
  FrontSide,
  GridHelper,
  Group,
  LoadingManager,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Sphere,
  SphereGeometry,
  SpotLight,
  Vector3
} from 'three'
import { GLTFLoader, OrbitControls } from 'three/examples/jsm/Addons.js'
import { gui } from './config'
import { bakeSwayWeights, getWindMaterial } from './atmosphere/materials'
import { Glow } from './atmosphere/Glow'
import DayNightCycle from './dayNightCycle'
import { LightObject } from './LightObject'
import { setupLightHouseBeam } from './object/LightHouseBeam'
import { CameraRig } from './cameraRig'
import SpatialSound from './SpatialSounds'
import { Weather, WeatherKind } from './atmosphere/Weather'
import { ShootingStars } from './atmosphere/ShootingStars'
import { Airship } from './object/Airship'
import { IslandLife } from './life/IslandLife'
import { Walker } from './Walker'
import { weatherOverride } from './utils/featureFlags'
import { addIslandProps } from './object/IslandProps'

/***
 * =============================
 *  GLOBAL CONFIGURATIONS
 * =============================
 */
const folder2 = gui.addFolder('World')
export const worldParameters = {
  paused: false,
  debug: false,
  worldTime: 0.25,
  setTime: 0.25,
  alwaysDay: false,
  islandHidden: false
}
const onWorldToggleDebug = (value: boolean) => {
  World.instance.toggleDebug()
  World.instance.innerBoundingBoxHelper.visible = value
  World.instance.dayNightCycle.moonHelper!.visible = value
  World.instance.dayNightCycle.sunHelper!.visible = value
}

folder2.add(worldParameters, 'paused').name('Paused')
folder2.add(worldParameters, 'debug').name('Debug').onChange(onWorldToggleDebug)
folder2.add(worldParameters, 'worldTime').name('worldTime').listen().disable()
folder2
  .add(worldParameters, 'setTime', 0, 1)
  .name('Set Time')
  .onChange((value: number) => {
    World.instance.dayNightCycle.setTimeOfDay(value)
  })
folder2
  .add(worldParameters, 'alwaysDay')
  .name('Always Day')
  .onChange((value: boolean) => {
    if (value) {
      World.instance.dayNightCycle.setTimeOfDay(0.505)
      World.instance.dayNightCycle.constantTime = true
    } else {
      World.instance.dayNightCycle.setTimeOfDay(worldParameters.worldTime)
      World.instance.dayNightCycle.constantTime = false
    }
  })
folder2
  .add(worldParameters, 'islandHidden')
  .name('Hide island')
  .onChange((value: boolean) => {
    if (World.instance.island) {
      World.instance.baseMesh.visible = !value
    }
  })
folder2.open()

/** Debug controls for weather and island events (lil-gui, hidden by default) */
const lifeFolder = gui.addFolder('Island life')
const lifeParameters = {
  weather: (weatherOverride ?? 'auto') as WeatherKind | 'auto',
  shootingStar: () => World.instance.shootingStars.launch(World.instance.camera),
  airship: () => World.instance.airship.launch(),
  birthday: () => {
    const walker = Walker.focusedWalker ?? Walker.walkers[Math.floor(Math.random() * Walker.walkers.length)]
    if (walker) World.instance.life.celebrate(walker)
  },
  bench: () => lifeParameters.withSomeone((w) => World.instance.life.rest(w, 'bench', 60)),
  lounge: () => lifeParameters.withSomeone((w) => World.instance.life.rest(w, 'lounger', 60)),
  picnic: () => lifeParameters.withSomeone((w) => World.instance.life.rest(w, 'picnic', 60)),
  fishing: () => lifeParameters.withSomeone((w) => World.instance.life.goFishing(w, 90)),
  lighthouse: () => lifeParameters.withSomeone((w) => World.instance.life.visitLighthouse(w, 2)),
  /** A random Skybud that isn't the focused one */
  withSomeone: (action: (walker: Walker) => void) => {
    const others = Walker.walkers.filter((w) => w !== Walker.focusedWalker)
    const walker = others[Math.floor(Math.random() * others.length)]
    if (walker) action(walker)
  }
}
lifeFolder
  .add(lifeParameters, 'weather', ['auto', 'clear', 'rain', 'snow', 'fog'])
  .name('Weather')
  .onChange((value: WeatherKind | 'auto') => {
    World.instance.weather.force(value === 'auto' ? null : value)
  })
lifeFolder.add(lifeParameters, 'shootingStar').name('Shooting star')
lifeFolder.add(lifeParameters, 'airship').name('Send the airship')
lifeFolder.add(lifeParameters, 'birthday').name('Birthday party (focused or random)')
lifeFolder.add(lifeParameters, 'bench').name('Sit someone on the bench')
lifeFolder.add(lifeParameters, 'lounge').name('Lounge on a swimming chair')
lifeFolder.add(lifeParameters, 'picnic').name('Have a picnic')
lifeFolder.add(lifeParameters, 'fishing').name('Go fishing')
lifeFolder.add(lifeParameters, 'lighthouse').name('Climb the lighthouse')


export class World {
  static instance: World = null!
  GLTFLoader: GLTFLoader
  loadManager: LoadingManager = null!

  island: Group = null!
  baseMesh: Mesh = null!
  innerBoundingBox: Box3 = null!
  raycaster: Raycaster = new Raycaster()
  dayNightCycle: DayNightCycle
  isDebug = false

  meshesExcludingIsland: Mesh[] = []
  lightObjects: LightObject[] = []
  cameraRig: CameraRig
  weather: Weather
  shootingStars: ShootingStars
  airship: Airship
  life: IslandLife
  debugGrid: GridHelper = null!
  innerBoundingBoxHelper: Box3Helper = null!
  constructor(
    public scene: Scene,
    public controls: OrbitControls,
    public camera: PerspectiveCamera
  ) {
    this.loadManager = new LoadingManager()
    this.GLTFLoader = new GLTFLoader(this.loadManager)
    this.loadManager.onStart = () => {
      useViewContext.getState().setLoading(true)
      console.log('Loading started')
    }
    // this.loadManager.onProgress = (url, itemsLoaded, itemsTotal) => {
    //     console.log(`Loading ${url}: ${itemsLoaded} of ${itemsTotal} files loaded`);
    // };
    this.loadManager.onLoad = () => {
      console.log('World Loading complete')
      useViewContext.getState().setLoading(false)
    }
    this.loadManager.onError = (url) => {
      console.error(`Error loading ${url}`)
    }

    this.dayNightCycle = new DayNightCycle(this.scene, this.camera)
    this.cameraRig = new CameraRig(this.camera, this.controls)

    this.weather = new Weather(this.scene, SpatialSound.listener, weatherOverride)
    this.dayNightCycle.weather = this.weather.influence
    this.shootingStars = new ShootingStars()
    this.scene.add(this.shootingStars.mesh)
    this.airship = new Airship()
    this.scene.add(this.airship.group)
    this.life = new IslandLife(this, this.weather)
    this.shootingStars.onStar = (direction) => this.life.onShootingStar(direction)
    this.airship.onDeparture = () => this.life.onAirshipDeparture()

    this.renderGrid()

    World.instance = this
  }

  renderGrid = () => {
    this.debugGrid = new GridHelper(100, 100, 0x0000ff, 0x808080)
    // gridHelper.rotation.x = Math.PI / 2
    this.debugGrid.visible = this.isDebug

    this.scene.add(this.debugGrid)
  }

  toggleDebug() {
    this.isDebug = !this.isDebug
    if (this.innerBoundingBoxHelper) {
      this.innerBoundingBoxHelper.visible = this.isDebug
    }
    if (this.debugGrid) {
      this.debugGrid.visible = this.isDebug
    }
    if (this.lightHouseBeam) {
      this.lightHouseBeam.spotlightHelper.visible = this.isDebug
    }

    if(this.spatialSounds){
      Object.values(this.spatialSounds).forEach((sound) => {
        sound.debugSphere.visible = this.isDebug
      })
    }
  }

  lightHouseBeam: ReturnType<typeof setupLightHouseBeam> & {
    target: Group
    glow: Glow
  } = null!
  private setupLights = () => {
    this.island.traverse((child) => {
      if ((child as Mesh).isMesh || (child as any).isSkinnedMesh) {
        if ((child as any).material) {
          ;(child as any).material!.side = FrontSide
        }
        if (((child as any).material as MeshStandardMaterial).emissiveMap) {
          if (child.name.includes('M_Light_House')) {
            // The lighthouse shares its material with the campfire, but they
            // light up on different schedules
            ;(child as Mesh).material = ((child as Mesh).material as MeshStandardMaterial).clone()
          }
          // Fire-like color
          const newLightObject = new LightObject(this, child as any)
          this.lightObjects.push(newLightObject)
          if (child.name.includes('M_Fire_Wood')) {
            newLightObject.setLightColor(new Color('#ff9440'))
            newLightObject.isFlickering = true
            newLightObject.isConstant = true
            newLightObject.lightStrength = 1.3
            newLightObject.light.distance = 4
            newLightObject.setGlow('#ff8a3a', 0.9, 0.9)
          }
          if (child.name.includes('M_Light_House')) {

            const {
              light,
              parent,
              mesh: lightMesh,
              spotlightHelper
            } = setupLightHouseBeam()

            const targetPos = child.position
              .clone()
              .add(this.island.position.clone())
            const newPos = child.position
              .clone()
              .add(this.island.position.clone())
              .add(new Vector3(0, 2.25, 0))

            const target = new Group()
            this.scene.add(parent)
            this.scene.add(target)

            parent.position.copy(newPos)
            target.position.copy(targetPos)

            // The lamp room gets the halo, not the base of the tower
            newLightObject.glow?.sprite.removeFromParent()
            newLightObject.glow = null
            newLightObject.isFlickering = false
            const lampGlow = new Glow('#fff1b8', 1.6, 0.8)
            lampGlow.sprite.position.copy(newPos)
            this.scene.add(lampGlow.sprite)

            this.lightHouseBeam = {
              light,
              parent,
              mesh: lightMesh,
              spotlightHelper,
              target: target,
              glow: lampGlow
            }

            spotlightHelper.update()

            lightMesh.material.uniforms.lightColor.value.set(
              new Color('#ffffaa')
            )
            lightMesh.material.uniforms.spotPosition.value =
              lightMesh.position.clone()
          }

          if (child.name.includes('lantern')) {
            newLightObject.light.angle = Math.PI / 2.4
            newLightObject.light.penumbra = 0.8
            newLightObject.light.distance = 2.2
            newLightObject.light.position.add(new Vector3(0, -0.6, 0))
            newLightObject.setGlow('#ffc46b', 0.5, 0.85)
          }
        }
      }
    })
  }

  spatialSounds: {
    fireFliesSounds: SpatialSound
    campFireSounds: SpatialSound
  } = {
    fireFliesSounds: null!,
    campFireSounds: null!
  }
  private setupSpatialSounds = () => {

    const fireFliesSounds = new SpatialSound('/audio/cricket_single.mp3',{
      loop: true,
      autoplay: true,
      volume: 1,
      refDistance: 0.05,
      rolloffFactor: 0.9,
      maxDistance: 1,
      debugColor: new Color(0xffaa00)
    })
    const position = new Vector3(0, 5, 0)
    fireFliesSounds.addToObject(this.island)
    fireFliesSounds.setPosition(position.x, position.y, position.z)
    this.spatialSounds.fireFliesSounds = fireFliesSounds
    
    const campFireSounds = new SpatialSound('/audio/campfire-crackling.mp3',{
      loop: true,
      autoplay: true,
      volume: 1,
      refDistance: 0.05,
      rolloffFactor: 0.9,
      maxDistance: 1.2,
      debugColor: new Color(0xff0000)
    })
    const campfirePosition = new Vector3(-1.7, 5, 2.55)
    campFireSounds.addToObject(this.island)
    campFireSounds.setPosition(campfirePosition.x, campfirePosition.y, campfirePosition.z)
    this.spatialSounds.campFireSounds = campFireSounds


  }

  public load = async () => {
    const asset = await this.GLTFLoader.loadAsync('/assets/island.glb')

    asset.scene.position.set(0, -4, 0)
    this.island = asset.scene
    // The island never moves: compute its matrices now and freeze them.
    // (Freezing used to happen on a timer, and if no frame had rendered by
    // then, e.g. in a background tab, the island stayed at y=0.)
    this.island.updateMatrixWorld(true)
    this.island.traverse((child) => {
      child.matrixAutoUpdate = false
    })

    // Find the actual mesh in the loaded model
    this.island.traverse((child) => {
      if ((child as Mesh).isMesh || (child as any).isSkinnedMesh) {
        child.castShadow = true
        child.receiveShadow = true
        // We'll use the first mesh we find as our island surface
        if (child.name === 'M_Floating_Base_') {
          this.baseMesh = child as Mesh
          child.castShadow = false
        } else {
          this.meshesExcludingIsland.push(child as Mesh)
        }
        // Tiny rocks don't need to render into the shadow map
        if (child.name.startsWith('M_Rock')) {
          const box = new Box3().setFromObject(child)
          if (box.max.y - box.min.y < 0.5) child.castShadow = false
        }
        // Vegetation sways in the wind
        if (/^M_(Tree|Bamboo|Grass)/.test(child.name)) {
          const mesh = child as Mesh
          bakeSwayWeights(mesh)
          mesh.material = getWindMaterial(mesh.material as MeshStandardMaterial)
        }
      }
    })

    this.setupLights()
    this.setupSpatialSounds()
    // Calculate island bounding box
    const source = new Box3().setFromObject(this.baseMesh)
    const min = source.min.clone().setZ(-6).setX(-8).setY(-1)
    const max = source.max.clone().setZ(8).setX(8)
    // (This used to subtract 4 from max.y to make up for the island's world
    // matrix not being computed yet; it is now, see above.)
    this.innerBoundingBox = new Box3().setFromPoints([min, max])

    // Stools, a beach lounger and parasol, a picnic blanket (lib/object/IslandProps.ts).
    // After the bounds: placing them reads the ground height.
    addIslandProps(this)
    /**
     * Add debug helper for the bounding box
     */
    this.innerBoundingBoxHelper = new Box3Helper(
      this.innerBoundingBox,
      0xffff00
    )
    this.innerBoundingBoxHelper.visible = this.isDebug
    this.scene.add(this.innerBoundingBoxHelper)
    this.innerBoundingBoxHelper.updateMatrix()
    // this.baseMesh.visible = false
    this.scene.add(this.island)

  }

  getRandomPositionOnIsland(): Vector3 {
    if (!this.innerBoundingBox || !this.baseMesh) {
      return new Vector3(0, 0, 0)
    }

    // Get island dimensions
    const min = this.innerBoundingBox.min
    const max = this.innerBoundingBox.max

    // Generate random x and z within island bounds (shrink a bit to keep away from edges)
    const margin = 0.1
    const x = Math.random() * (max.x - min.x - margin * 2) + min.x + margin
    const z = Math.random() * (max.z - min.z - margin * 2) + min.z + margin

    // Use raycasting to find height at this point
    const rayStart = new Vector3(x, max.y + 1, z) // Start above the island
    const rayDirection = new Vector3(0, -1, 0) // Cast downward
    this.raycaster.far = 2
    this.raycaster.set(rayStart, rayDirection)
    const intersects = this.raycaster.intersectObject(this.baseMesh)
    if (intersects.length > 0) {
      // Place slightly above the intersection point to avoid z-fighting
      const y = intersects[0].point.y + 0.01
      return new Vector3(x, y, z)
    }

    // Fallback if no intersection
    return new Vector3(x, max.y, z)
  }

  /**
   * Ground height under (x, z), or null when there is no walkable ground.
   *
   * Raycasting the island for every walker every frame is the main CPU cost
   * of the world, so heights are sampled lazily on a small grid and cached
   * (the island never moves). Between samples the low-poly surface is close
   * to planar, so bilinear interpolation is accurate to a fraction of a mm.
   */
  private groundCache = new Map<number, number>()
  private static GROUND_CELL = 0.1
  private groundRayOrigin = new Vector3()
  private static DOWN = new Vector3(0, -1, 0)

  private sampleGround(ix: number, iz: number): number {
    const key = ix * 100000 + iz
    const cached = this.groundCache.get(key)
    if (cached !== undefined) return cached
    const cell = World.GROUND_CELL
    const height = this.raycastGround(ix * cell, iz * cell)
    const value = height === null ? NaN : height
    this.groundCache.set(key, value)
    return value
  }

  private raycastGround(x: number, z: number): number | null {
    if (!this.baseMesh || !this.innerBoundingBox) return null
    this.groundRayOrigin.set(x, this.innerBoundingBox.max.y + 1, z)
    this.raycaster.far = 2
    this.raycaster.set(this.groundRayOrigin, World.DOWN)
    const hit = this.raycaster.intersectObject(this.baseMesh, false)
    return hit.length > 0 ? hit[0].point.y : null
  }

  /** World-space bounding spheres of the static props, computed once */
  private obstacleSpheres: { mesh: Mesh; sphere: Sphere }[] = []

  /** Props whose bounds are within `range` of `position` (walkers only raycast these) */
  getObstaclesNear(position: Vector3, range: number, out: Mesh[] = []): Mesh[] {
    out.length = 0
    if (this.obstacleSpheres.length === 0 && this.meshesExcludingIsland.length > 0) {
      for (const mesh of this.meshesExcludingIsland) {
        if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere()
        const sphere = mesh.geometry.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld)
        this.obstacleSpheres.push({ mesh, sphere })
      }
    }
    for (const { mesh, sphere } of this.obstacleSpheres) {
      const limit = sphere.radius + range
      if (sphere.center.distanceToSquared(position) < limit * limit) out.push(mesh)
    }
    return out
  }

  getGroundHeight(x: number, z: number): number | null {
    const cell = World.GROUND_CELL
    const fx = x / cell
    const fz = z / cell
    const ix = Math.floor(fx)
    const iz = Math.floor(fz)
    const h00 = this.sampleGround(ix, iz)
    const h10 = this.sampleGround(ix + 1, iz)
    const h01 = this.sampleGround(ix, iz + 1)
    const h11 = this.sampleGround(ix + 1, iz + 1)
    if (Number.isNaN(h00 + h10 + h01 + h11)) {
      // Near an edge: be exact
      return this.raycastGround(x, z)
    }
    const tx = fx - ix
    const tz = fz - iz
    return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz
  }

  public get paused() {
    return worldParameters.paused
  }

  public update = (delta: number) => {
    if (worldParameters.paused) return
    // Weather first: it tints the sky the day/night cycle is about to apply
    this.weather.update(
      delta,
      this.controls.target,
      this.camera.position.distanceTo(this.controls.target),
      this.dayNightCycle.pixelRatio,
      window.innerHeight
    )
    if (this.dayNightCycle) {
      this.dayNightCycle.update(delta)
      worldParameters.worldTime = parseFloat(
        this.dayNightCycle.getTimeOfDay().toFixed(4)
      )
    }

    this.lightObjects.forEach((lightObject) => {
      lightObject.update(delta)
    })

    if (this.lightHouseBeam) {
      // The lighthouse also guides through fog and rain
      const intensity = this.dayNightCycle.lampFactor
      this.lightHouseBeam.light.intensity = intensity * 5
      this.lightHouseBeam.mesh.material.uniforms.intensityModifier.value =
        intensity * 0.8
      this.lightHouseBeam.mesh.visible = intensity > 0.01
      this.lightHouseBeam.glow.setStrength(intensity)

      const radius = 5
      const speed = 0.2 // radians per second
      const center = this.lightHouseBeam.parent.position.clone()
      const target = this.lightHouseBeam.target
      // Get the current position relative to center
      const relativePos = target.position.clone().sub(center)

      // Calculate current angle in radians
      const currentAngle = Math.atan2(relativePos.z, relativePos.x)

      // Calculate new angle based on speed and delta time
      const newAngle = currentAngle + speed * delta

      // Update position to follow circular path
      target.position.x = center.x + radius * Math.cos(newAngle)
      target.position.z = center.z + radius * Math.sin(newAngle)
      target.position.y = center.y //+ 1.5

      this.lightHouseBeam.light.target.position.copy(target.position)

      this.lightHouseBeam.mesh.lookAt(target.position)
      this.lightHouseBeam.spotlightHelper.update()
    }

    this.shootingStars.update(delta, this.camera, this.dayNightCycle.starVisibility)
    this.airship.update(delta, this.dayNightCycle.lampFactor)
    if (this.airship.active) this.life.onAirshipNearby(this.airship.position)
    this.life.update(delta, window.innerHeight, this.dayNightCycle.pixelRatio)

    if(this.spatialSounds.fireFliesSounds && !this.spatialSounds.fireFliesSounds.isTransitioning){
      if(!this.dayNightCycle.isDay){
        if(this.spatialSounds.fireFliesSounds.getSound().getVolume() === 0){
          this.spatialSounds.fireFliesSounds.transitionIn()
        }
      }else{
        if(this.spatialSounds.fireFliesSounds.getSound().getVolume() > 0){
          this.spatialSounds.fireFliesSounds.transitionOut()
        }
      }
    }

  }

  /** Smoothly moves the orbit target (and optionally the zoom) to a point */
  moveCamera = (value: {
    targetX?: number
    targetY?: number
    targetZ?: number
    distance?: number
  }) => {
    return this.cameraRig.moveTo(
      new Vector3(value.targetX ?? 0, value.targetY ?? 0, value.targetZ ?? 0),
      { distance: value.distance }
    )
  }
}
