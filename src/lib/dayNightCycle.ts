import {
  Camera,
  Color,
  Matrix4,
  DirectionalLight,
  DirectionalLightHelper,
  Fog,
  HemisphereLight,
  Object3D,
  Scene,
  Vector3
} from 'three'
import { FireFlies } from './utils/fireflies'
import { quality } from './quality'
import { Sky } from './atmosphere/Sky'
import { Clouds } from './atmosphere/Clouds'
import { AtmosphereState, createAtmosphereState, sampleAtmosphere } from './atmosphere/palette'
import { atmosphereUniforms } from './atmosphere/materials'

/** Center of the interesting part of the island (world space) */
const ISLAND_FOCUS = new Vector3(0, 1, 1)
/** Radius of the area that must receive shadows */
const SHADOW_RADIUS = 11

const _lightBasis = new Matrix4()
const _axisX = new Vector3()
const _axisY = new Vector3()
const _origin = new Vector3()
const _up = new Vector3(0, 1, 0)

/** How the weather bends the palette, set every frame by Weather (all 0..1) */
export type WeatherInfluence = {
  /** Grey sky, dim sun, no stars */
  overcast: number
  /** Thick low fog closing in around the island */
  fog: number
  /** Light rain haze (fog that only closes in a little) */
  haze: number
  /** Dark enough by day for lanterns and lamps to come on */
  gloom: number
  /** Extra wind for swaying vegetation */
  wind: number
}

const FOG_NEAR = 38
const FOG_FAR = 170
const _grey = new Color()
const _fogTint = new Color('#c9cfd6')

/** Pulls a color toward its own grey (and slightly toward a mid grey) */
const overcastColor = (c: Color, amount: number, brightness: number) => {
  const l = c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722
  _grey.setRGB(l * brightness + 0.06, l * brightness + 0.065, l * brightness + 0.08)
  c.lerp(_grey, amount)
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * DayNightCycle manages lighting, sky, fog, clouds and ambient particles.
 *
 * Lighting model (kept deliberately cheap so it runs everywhere):
 * - one directional "key" light that is the sun by day and the moon by night,
 *   and is the only shadow caster in the scene;
 * - one hemisphere light for sky/ground bounce;
 * - colors and intensities come from the palette in atmosphere/palette.ts.
 */
class DayNightCycle {
  private scene: Scene
  private camera: Camera
  private keyLight: DirectionalLight
  private ambientLight: HemisphereLight
  private fog: Fog
  readonly sky: Sky
  readonly clouds: Clouds
  private timeOfDay: number = 0.36 // Start on a warm morning (values 0-1)
  private dayDuration: number = 100 // Duration of full cycle in seconds
  private autoRotate: boolean = true
  private elapsed = 0
  private fireflies: FireFlies | null = null
  private motes: FireFlies | null = null
  private state = createAtmosphereState()

  /** Center / radius of the area the shadow map covers (follows the camera) */
  private shadowFocus = ISLAND_FOCUS.clone()
  private shadowRadius = SHADOW_RADIUS
  /** Camera distance to its target (fog thickness is relative to it) */
  private cameraDistance = 26
  private lightDirection = new Vector3(0, 1, 0)

  readonly sunDirection = new Vector3()
  readonly moonDirection = new Vector3()
  /** 0 in full daylight, 1 at night. Lanterns, fireflies and glows follow it. */
  nightFactor = 0
  pixelRatio = 1

  constantTime = false

  weather: WeatherInfluence = { overcast: 0, fog: 0, haze: 0, gloom: 0, wind: 0 }

  /** 0..1 how much lamps and lanterns should glow: night, or a gloomy day */
  get lampFactor() {
    return Math.max(this.nightFactor, this.weather.gloom)
  }

  /** 0..1 how visible the stars are (night and clear skies) */
  get starVisibility() {
    return this.state.stars
  }

  /** Whether lanterns are out: at night, or by day in fog / heavy rain */
  get lampsOn() {
    return !this.isDay || this.weather.gloom > 0.5
  }

  // Debug values
  sunHelper: DirectionalLightHelper
  moonHelper: DirectionalLightHelper

  constructor(scene: Scene, camera: Camera) {
    this.scene = scene
    this.camera = camera

    // Main light. Only shadow caster in the scene.
    this.keyLight = new DirectionalLight(0xffffff, 1)
    this.keyLight.name = 'key_light'
    this.keyLight.castShadow = quality.shadowMapSize > 0
    this.keyLight.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize)
    const cam = this.keyLight.shadow.camera
    cam.left = -SHADOW_RADIUS
    cam.right = SHADOW_RADIUS
    cam.top = SHADOW_RADIUS
    cam.bottom = -SHADOW_RADIUS
    cam.near = 1
    cam.far = 70
    this.keyLight.shadow.bias = -0.0004
    this.keyLight.shadow.normalBias = 0.02
    this.keyLight.shadow.radius = quality.softShadows ? 3 : 1
    this.keyLight.target = new Object3D()
    this.keyLight.target.position.copy(ISLAND_FOCUS)
    this.scene.add(this.keyLight, this.keyLight.target)

    this.sunHelper = new DirectionalLightHelper(this.keyLight, 5, 0x00ff00)
    this.sunHelper.visible = false
    this.moonHelper = this.sunHelper
    this.scene.add(this.sunHelper)

    this.ambientLight = new HemisphereLight(0xffffff, 0x444444, 1)
    this.scene.add(this.ambientLight)

    this.fog = new Fog(0xffffff, FOG_NEAR, FOG_FAR)
    this.scene.fog = this.fog

    this.sky = new Sky(quality.starCount)
    this.scene.add(this.sky.group)

    this.clouds = new Clouds(quality.cloudCount)
    this.scene.add(this.clouds.group)

    if (quality.fireflyCount > 0) {
      this.fireflies = new FireFlies(this.scene, {
        groupCount: 1,
        firefliesPerGroup: quality.fireflyCount,
        groupRadius: new Vector3(3.2, 0.25, 3.2),
        center: new Vector3(0.3, 1.35, 1.6),
        noiseTexture: null,
        size: 0.06,
        amplitude: 0.45,
        speed: 0.6
      })
      this.fireflies.fireflyMaterial.setColor(new Color('#ffe98a'))
      this.fireflies.fireflyMaterial.setOpacity(0.0)
    }

    if (quality.moteCount > 0) {
      // Pollen / dust drifting in the sunlight
      this.motes = new FireFlies(this.scene, {
        groupCount: 1,
        firefliesPerGroup: quality.moteCount,
        groupRadius: new Vector3(3.5, 0.35, 3.5),
        center: new Vector3(0.3, 1.5, 1.4),
        noiseTexture: null,
        size: 0.018,
        amplitude: 0.9,
        speed: 0.25,
        minAngularSize: 0.0025
      })
      this.motes.fireflyMaterial.setColor(new Color('#ffe2a0'))
      this.motes.fireflyMaterial.setFireFlyRadius(0.06)
      this.motes.fireflyMaterial.setOpacity(0.0)
    }

    // Initialize with current time
    this.updateCycle(this.timeOfDay)
  }

  /**
   * Set the time of day/night cycle
   * @param time Value between 0 and 1 (0 = midnight, 0.5 = noon, 1 = midnight again)
   */
  public setTimeOfDay(time: number): void {
    this.timeOfDay = Math.max(0, Math.min(1, time))
    this.updateCycle(this.timeOfDay)
  }

  /**
   * Get current time of day
   * @returns Value between 0 and 1
   */
  public getTimeOfDay(): number {
    return this.timeOfDay
  }

  /**
   * Toggle automatic rotation
   * @param autoRotate Whether to automatically rotate day/night
   */
  public setAutoRotate(autoRotate: boolean): void {
    this.autoRotate = autoRotate
  }

  /**
   * Set the duration of a full day-night cycle
   * @param seconds Duration in seconds
   */
  public setDayDuration(seconds: number): void {
    this.dayDuration = Math.max(1, seconds)
  }

  private computeSunAngleAndHeight(time: number) {
    // Calculate sun angle (0 = midnight, 0.5 = noon)
    const sunAngle = 2 * Math.PI * time - Math.PI / 2
    const sunHeight = Math.sin(sunAngle)

    return { sunAngle, sunHeight }
  }

  /**
   * Direction (and distance 30) of the sun, or of the moon when mirrored.
   * The path is tilted toward the default camera so objects are never lit
   * perfectly from above or behind.
   */
  public computeSunPosition(time: number, mirror?: boolean): Vector3 {
    const { sunAngle } = this.computeSunAngleAndHeight(time)
    const sign = mirror ? -1 : 1
    return new Vector3(
      sign * Math.cos(sunAngle),
      sign * Math.sin(sunAngle) * 0.88,
      0.42
    )
      .normalize()
      .multiplyScalar(30)
  }

  setDay = () => {
    this.timeOfDay = 0.25
  }

  setNight = () => {
    this.timeOfDay = 0.75
  }

  get isDay(): boolean {
    return this.timeOfDay > 0.25 && this.timeOfDay < 0.75
  }

  get isDayIncludingTwilightDawn(): boolean {
    return this.timeOfDay > 0.15 && this.timeOfDay < 0.9
  }

  /**
   * Update the cycle based on the current time
   * @param time Value between 0 and 1
   */
  private updateCycle(time: number): void {
    const { sunHeight } = this.computeSunAngleAndHeight(time)
    const state = sampleAtmosphere(time, this.state)
    this.applyWeather(state)

    this.sunDirection.copy(this.computeSunPosition(time)).normalize()
    this.moonDirection.copy(this.computeSunPosition(time, true)).normalize()
    this.nightFactor = 1 - smoothstep(-0.18, 0.12, sunHeight)

    // The key light follows whichever body is above the horizon. The palette
    // brings its intensity to ~0 at sunrise/sunset, so the swap is invisible.
    const dir = sunHeight >= 0 ? this.sunDirection : this.moonDirection
    const horizonFade = smoothstep(0.0, 0.08, Math.abs(dir.y))
    this.lightDirection.copy(dir)
    this.placeKeyLight()
    this.keyLight.color.copy(state.keyColor)
    this.keyLight.intensity = state.keyIntensity * horizonFade

    this.ambientLight.color.copy(state.hemiSky)
    this.ambientLight.groundColor.copy(state.hemiGround)
    this.ambientLight.intensity = state.hemiIntensity

    // Fog matches the horizon so the island melts into the sky
    this.fog.color.copy(state.horizon).lerp(state.bottom, 0.25)
    const w = this.weather
    if (w.fog > 0.001 || w.haze > 0.001) {
      // Thick fog brightens toward a soft grey (by day) and closes in
      this.fog.color.lerp(_fogTint, w.fog * 0.45 * (1 - this.nightFactor * 0.8))
      // Relative to what the camera looks at, so the subject stays readable
      // and only the distance disappears (whole island or a close-up alike)
      const close = Math.max(w.fog, w.haze * 0.45)
      const d = this.cameraDistance
      this.fog.near = FOG_NEAR + (d * 0.35 - FOG_NEAR) * close
      this.fog.far = FOG_FAR + (d * 1.5 + 6 - FOG_FAR) * close
    } else {
      this.fog.near = FOG_NEAR
      this.fog.far = FOG_FAR
    }
    atmosphereUniforms.uWind.value = 1 + w.wind
    this.clouds.setOvercast(w.overcast)

    // Clouds keep a little self-light so they stay soft at night
    this.clouds.setAmbientTint(state.zenith, 0.35 + this.nightFactor * 0.15)

    // Characters' rim light picks up the sky color
    atmosphereUniforms.uRimColor.value.copy(state.horizon).lerp(state.keyColor, 0.4)
    atmosphereUniforms.uRimStrength.value = 0.28 + this.nightFactor * 0.25

    // Fireflies and pollen hide from the rain and snow
    const clearSky = 1 - w.overcast
    this.fireflies?.fireflyMaterial.setOpacity(this.nightFactor * 0.9 * clearSky)
    this.fireflies?.setVisible(this.nightFactor * clearSky > 0.02)
    const dayFactor = (1 - this.nightFactor) * smoothstep(0.1, 0.45, sunHeight) * clearSky
    this.motes?.fireflyMaterial.setOpacity(dayFactor * 0.3)
    this.motes?.setVisible(dayFactor > 0.02)

    if (this.sunHelper.visible) this.sunHelper.update()
  }

  /** Greys out the palette for rain / snow / fog before it is applied */
  private applyWeather(state: AtmosphereState) {
    const w = this.weather
    const amount = w.overcast
    if (amount <= 0.001) return
    // Snow and fog stay bright, rain is darker
    const brightness = 1.05 - amount * 0.15
    overcastColor(state.zenith, amount * 0.75, brightness)
    overcastColor(state.horizon, amount * 0.7, brightness)
    overcastColor(state.bottom, amount * 0.6, brightness)
    overcastColor(state.hemiSky, amount * 0.6, 1)
    overcastColor(state.keyColor, amount * 0.5, 1)
    state.keyIntensity *= 1 - amount * 0.6
    state.sunGlow *= 1 - amount * 0.85
    state.stars *= 1 - amount * 0.9
  }

  /**
   * Fit the shadow map to what the camera is looking at: the whole island
   * when zoomed out, a small area (much sharper shadows) when zoomed in on a
   * Skybud. Same cost either way.
   */
  public setShadowFocus(target: Vector3, cameraDistance: number) {
    this.cameraDistance = cameraDistance
    // Quantized so zooming doesn't make shadow edges crawl continuously
    const wanted = Math.min(SHADOW_RADIUS, Math.max(1.2, cameraDistance * 0.75))
    const radius = Math.min(SHADOW_RADIUS, Math.pow(1.25, Math.ceil(Math.log(wanted) / Math.log(1.25))))
    if (radius >= SHADOW_RADIUS * 0.8) {
      this.shadowFocus.copy(ISLAND_FOCUS)
    } else {
      this.shadowFocus.copy(target)
    }
    if (radius !== this.shadowRadius) {
      this.shadowRadius = radius
      const cam = this.keyLight.shadow.camera
      cam.left = -radius
      cam.right = radius
      cam.top = radius
      cam.bottom = -radius
      cam.updateProjectionMatrix()
    }
    this.placeKeyLight()
  }

  private placeKeyLight() {
    // Snap the focus to whole shadow-map texels (in light space) so shadows
    // don't shimmer while the camera follows a walking Skybud
    const texel = (2 * this.shadowRadius) / Math.max(1, quality.shadowMapSize)
    _lightBasis.lookAt(this.lightDirection, _origin, _up)
    _axisX.setFromMatrixColumn(_lightBasis, 0)
    _axisY.setFromMatrixColumn(_lightBasis, 1)
    const focus = this.keyLight.target.position.copy(this.shadowFocus)
    const fx = focus.dot(_axisX)
    const fy = focus.dot(_axisY)
    focus.addScaledVector(_axisX, Math.round(fx / texel) * texel - fx)
    focus.addScaledVector(_axisY, Math.round(fy / texel) * texel - fy)
    this.keyLight.position.copy(focus).addScaledVector(this.lightDirection, 30)
  }

  /**
   * Update the day-night cycle
   * @param deltaSeconds Seconds since last update
   */
  public update(deltaSeconds: number): void {
    this.elapsed += deltaSeconds
    atmosphereUniforms.uTime.value = this.elapsed

    if (this.autoRotate) {
      const timeIncrement = deltaSeconds / this.dayDuration
      /***
       * If constantTime is true, we don't want to update the time of day
       */
      if (!this.constantTime) {
        this.timeOfDay = (this.timeOfDay + timeIncrement) % 1
      }
      this.updateCycle(this.timeOfDay)
    }

    this.sky.update(
      this.camera,
      this.state,
      this.sunDirection,
      this.moonDirection,
      this.elapsed,
      this.pixelRatio
    )
    this.clouds.update(deltaSeconds, this.elapsed)
    this.fireflies?.update(deltaSeconds)
    this.motes?.update(deltaSeconds)
  }
}

export default DayNightCycle
