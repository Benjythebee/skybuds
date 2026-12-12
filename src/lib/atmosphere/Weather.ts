import {
  AdditiveBlending,
  Audio,
  AudioListener,
  BufferAttribute,
  BufferGeometry,
  Color,
  LineSegments,
  NormalBlending,
  Points,
  Scene,
  ShaderMaterial,
  Vector3
} from 'three'
import { quality } from '../quality'
import type { WeatherInfluence } from '../dayNightCycle'

export type WeatherKind = 'clear' | 'rain' | 'snow' | 'fog'

/** Size of the precipitation box when looking at the whole island */
const FULL_SIZE = 20
/** Reference camera distance for FULL_SIZE (the default island view) */
const FULL_DISTANCE = 26

const COUNTS = {
  high: { rain: 9000, snow: 5000 },
  medium: { rain: 5500, snow: 3200 },
  low: { rain: 2500, snow: 1600 }
}

/**
 * Rain or snow falling in a box around what the camera looks at. Every drop
 * is animated in the vertex shader (one draw call, no per-frame CPU work);
 * positions are stored in a unit box and scaled by uniforms, so the box can
 * shrink around a close-up without rebuilding anything.
 */
class Precipitation {
  readonly object: LineSegments<BufferGeometry, ShaderMaterial> | Points<BufferGeometry, ShaderMaterial>
  private material: ShaderMaterial
  private geometry: BufferGeometry
  private vertsPerDrop: number

  constructor(
    private kind: 'rain' | 'snow',
    private count: number
  ) {
    this.vertsPerDrop = kind === 'rain' ? 2 : 1
    const n = count * this.vertsPerDrop
    const positions = new Float32Array(n * 3)
    const seeds = new Float32Array(n)
    const ends = new Float32Array(n)
    for (let i = 0; i < count; i++) {
      // Uniform in a disc (no visible square corners) and in height
      const a = Math.random() * Math.PI * 2
      const r = Math.sqrt(Math.random()) * 0.5
      const x = Math.cos(a) * r
      const z = Math.sin(a) * r
      const y = Math.random()
      const seed = Math.random()
      for (let v = 0; v < this.vertsPerDrop; v++) {
        const k = i * this.vertsPerDrop + v
        positions.set([x, y, z], k * 3)
        seeds[k] = seed
        ends[k] = v
      }
    }
    this.geometry = new BufferGeometry()
    this.geometry.setAttribute('position', new BufferAttribute(positions, 3))
    this.geometry.setAttribute('aSeed', new BufferAttribute(seeds, 1))
    this.geometry.setAttribute('aEnd', new BufferAttribute(ends, 1))

    const isRain = kind === 'rain'
    this.material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: isRain ? NormalBlending : AdditiveBlending,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uCenter: { value: new Vector3() },
        uSize: { value: FULL_SIZE },
        uHeight: { value: 12 },
        uSpeed: { value: isRain ? 7.5 : 0.55 },
        uLength: { value: 0.32 },
        uWind: { value: new Vector3(0.18, 0, 0.08) },
        uOpacity: { value: 0 },
        uColor: { value: new Color(isRain ? '#c8d6e6' : '#ffffff') },
        uPixelRatio: { value: 1 },
        uPointScale: { value: 1 }
      },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        attribute float aEnd;
        uniform float uTime;
        uniform vec3 uCenter;
        uniform float uSize;
        uniform float uHeight;
        uniform float uSpeed;
        uniform float uLength;
        uniform vec3 uWind;
        uniform float uPixelRatio;
        uniform float uPointScale;
        varying float vAlpha;
        void main() {
          // Falls from the top of the box, wraps around at the bottom
          float speed = uSpeed * (0.8 + aSeed * 0.4);
          float h = fract(position.y - uTime * speed / uHeight + aSeed * 7.0);
          vec3 p = vec3(position.x * uSize, h * uHeight - uHeight * 0.5, position.z * uSize);
          ${
            isRain
              ? `// Slanted by the wind; the tail end sits up-wind
          vec3 fall = normalize(vec3(uWind.x, -1.0, uWind.z));
          p += uWind * p.y * 0.25;
          p -= fall * uLength * (0.7 + aSeed * 0.6) * aEnd;`
              : `// Flakes drift and flutter
          float t = uTime * (0.5 + aSeed * 0.6) + aSeed * 31.0;
          p.x += sin(t) * 0.22 + uWind.x * p.y * 0.3;
          p.z += cos(t * 0.8) * 0.22 + uWind.z * p.y * 0.3;`
          }
          vec4 mv = modelViewMatrix * vec4(p + uCenter, 1.0);
          gl_Position = projectionMatrix * mv;
          // Fade in at the top and out at the bottom of the box
          vAlpha = smoothstep(0.0, 0.12, h) * smoothstep(1.0, 0.85, h);
          ${
            isRain
              ? ''
              : `gl_PointSize = max(1.6, (0.02 + aSeed * 0.025) * uPointScale / max(0.05, -mv.z)) * uPixelRatio;
          vAlpha *= 0.55 + aSeed * 0.45;`
          }
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying float vAlpha;
        void main() {
          ${
            isRain
              ? `gl_FragColor = vec4(uColor, vAlpha * uOpacity * 0.32);`
              : `float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.15, d);
          gl_FragColor = vec4(uColor * a * vAlpha * uOpacity * 0.8, 1.0);`
          }
        }`
    })

    this.object = isRain
      ? new LineSegments(this.geometry, this.material)
      : new Points(this.geometry, this.material)
    this.object.name = `weather_${kind}`
    this.object.frustumCulled = false
    this.object.renderOrder = 3
    this.object.visible = false
    this.object.matrixAutoUpdate = false
  }

  /**
   * @param amount 0..1 fade
   * @param target what the camera looks at
   * @param distance camera distance to the target
   */
  update(time: number, amount: number, target: Vector3, distance: number, pixelRatio: number, viewportHeight: number) {
    this.object.visible = amount > 0.005
    if (!this.object.visible) return
    const u = this.material.uniforms
    // Shrink the box around close-ups so the drops near the camera stay dense
    const size = Math.min(FULL_SIZE, Math.max(3, (distance / FULL_DISTANCE) * FULL_SIZE * 1.1))
    const height = Math.max(4, size * 0.62)
    u.uTime.value = time
    u.uSize.value = size
    u.uHeight.value = height
    u.uCenter.value.set(target.x, target.y + height * 0.2, target.z)
    u.uOpacity.value = amount
    u.uPixelRatio.value = pixelRatio
    // Point sizes in world units: px = size * viewportHeight / (2 tan(fov/2)) / depth
    u.uPointScale.value = viewportHeight / (2 * Math.tan((30 * Math.PI) / 360))
    // Fewer drops in a smaller box, but denser per unit volume than far away
    const fraction = Math.min(1, Math.max(0.05, Math.pow(size / FULL_SIZE, 2)))
    const drops = Math.ceil(this.count * fraction * Math.min(1, amount * 1.5))
    this.geometry.setDrawRange(0, drops * this.vertsPerDrop)
  }

  setWind(x: number, z: number) {
    this.material.uniforms.uWind.value.set(x, 0, z)
  }
}

/**
 * Stereo pink noise, normalized to a known loudness, with a cross-faded loop
 * point. Each channel is independent so the rain sounds wide, not centered.
 */
const createNoiseBuffer = (context: BaseAudioContext, seconds: number, rms: number) => {
  const length = Math.floor(context.sampleRate * seconds)
  const buffer = context.createBuffer(2, length, context.sampleRate)
  const fade = Math.floor(context.sampleRate * 0.25)
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel)
    // Paul Kellet's pink noise filter
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0
    let sum = 0
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1
      b0 = 0.99886 * b0 + white * 0.0555179
      b1 = 0.99332 * b1 + white * 0.0750759
      b2 = 0.969 * b2 + white * 0.153852
      b3 = 0.8665 * b3 + white * 0.3104856
      b4 = 0.55 * b4 + white * 0.5329522
      b5 = -0.7616 * b5 - white * 0.016898
      const v = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362
      b6 = white * 0.115926
      data[i] = v
      sum += v * v
    }
    const scale = rms / Math.sqrt(sum / length)
    for (let i = 0; i < length; i++) data[i] *= scale
    // Equal-power cross-fade of the end into the start: a seamless loop
    for (let i = 0; i < fade; i++) {
      const t = i / fade
      data[i] = data[i] * Math.sin((t * Math.PI) / 2) + data[length - fade + i] * Math.cos((t * Math.PI) / 2)
    }
  }
  return buffer
}

const RAIN = {
  /** Steady wash, the body of the rain (volume at full rain, close up) */
  washVolume: 0.09,
  /** Brighter patter on leaves and sand */
  patterVolume: 0.05,
  /**
   * Seconds for the sound to follow the weather. Short: the weather already
   * fades in and out over several seconds, and a long tail lingered into fog.
   */
  fadeTime: 0.8,
  /** Drops per second plinking nearby when zoomed in */
  dripRate: 2.2,
  dripVolume: 0.012
}

/**
 * Rain made from filtered noise (no audio file): a soft low wash, a quieter
 * high patter that comes and goes in gusts, and the odd drip when the camera
 * is close. Zoomed out, it is quieter and muffled, like rain heard from afar.
 * Plays through the shared AudioListener, so the mute button applies.
 */
class RainSound {
  private wash: Audio | null = null
  private patter: Audio | null = null
  private washFilter: BiquadFilterNode | null = null
  private washVolume = 0
  private patterVolume = 0
  private time = 0

  constructor(private listener: AudioListener) {}

  private create() {
    const context = this.listener.context
    const buffer = createNoiseBuffer(context, 6, 0.25)

    this.wash = new Audio(this.listener)
    this.wash.setBuffer(buffer)
    this.wash.setLoop(true)
    this.wash.setVolume(0)
    this.washFilter = context.createBiquadFilter()
    this.washFilter.type = 'lowpass'
    this.washFilter.frequency.value = 900
    this.washFilter.Q.value = 0.4
    this.wash.setFilter(this.washFilter)

    this.patter = new Audio(this.listener)
    this.patter.setBuffer(buffer)
    this.patter.setLoop(true)
    this.patter.setVolume(0)
    // Start elsewhere in the loop so the two layers don't line up
    this.patter.offset = 2.7
    const band = context.createBiquadFilter()
    band.type = 'bandpass'
    band.frequency.value = 3200
    band.Q.value = 0.6
    const soften = context.createBiquadFilter()
    soften.type = 'lowpass'
    soften.frequency.value = 6500
    this.patter.setFilters([band, soften])
  }

  /** A single soft drop: a tiny falling chirp, panned to one side */
  private drip(volume: number) {
    const context = this.listener.context
    if (context.state !== 'running') return
    const now = context.currentTime
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    const pan = context.createStereoPanner()
    const pitch = 1500 + Math.random() * 1700
    oscillator.type = 'sine'
    oscillator.frequency.setValueAtTime(pitch, now)
    oscillator.frequency.exponentialRampToValueAtTime(pitch * 0.55, now + 0.07)
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(volume, now + 0.004)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09)
    pan.pan.value = (Math.random() * 2 - 1) * 0.7
    oscillator.connect(gain).connect(pan).connect(this.listener.getInput())
    oscillator.start(now)
    oscillator.stop(now + 0.1)
    oscillator.onended = () => pan.disconnect()
  }

  /**
   * @param amount 0..1 rain strength
   * @param cameraDistance distance from the camera to what it looks at
   */
  update(delta: number, amount: number, cameraDistance: number) {
    if (amount < 0.001 && !this.wash) return
    if (!this.wash) this.create()
    const wash = this.wash!
    const patter = this.patter!
    this.time += delta

    // 1 in a close-up, ~0.4 when looking at the whole island from afar
    const closeness = Math.min(1, Math.max(0.4, 1.15 - cameraDistance / 40))
    // Slow, irregular gusts
    const t = this.time
    const gust = 0.5 + 0.5 * Math.sin(t * 0.31) * Math.sin(t * 0.77 + 1.3)

    const ease = 1 - Math.exp(-delta / RAIN.fadeTime)
    const washTarget = amount * RAIN.washVolume * (0.55 + 0.45 * closeness) * (0.9 + 0.1 * gust)
    const patterTarget = amount * RAIN.patterVolume * closeness * (0.45 + 0.55 * gust)
    this.washVolume += (washTarget - this.washVolume) * ease
    this.patterVolume += (patterTarget - this.patterVolume) * ease

    // ~30 dB under full rain: inaudible, stop the nodes
    const audible = this.washVolume > 0.003 || washTarget > 0.003
    if (audible && !wash.isPlaying) {
      wash.play()
      patter.play()
    }
    if (!audible) {
      if (wash.isPlaying) {
        wash.stop()
        patter.stop()
      }
      return
    }
    wash.setVolume(this.washVolume)
    patter.setVolume(this.patterVolume)
    // Far away the rain is muffled
    const context = this.listener.context
    this.washFilter!.frequency.setTargetAtTime(500 + 900 * closeness, context.currentTime, 0.3)

    if (closeness > 0.6 && amount > 0.4 && Math.random() < delta * RAIN.dripRate * closeness) {
      this.drip(RAIN.dripVolume * amount * (0.5 + Math.random() * 0.5))
    }
  }
}

const DURATION = {
  clear: [150, 360],
  rain: [60, 140],
  snow: [60, 140],
  fog: [50, 110]
} satisfies Record<WeatherKind, [number, number]>

/**
 * Odds of what follows a clear stretch ('clear': it just stays clear a while
 * longer). With the durations above that's about 10-11% of the time
 * raining, 7% foggy and 5% snowing (it was 13% rain, 7% snow).
 */
const SPELL_ODDS: [WeatherKind, number][] = [
  ['rain', 0.35],
  ['fog', 0.3],
  ['snow', 0.17],
  ['clear', 0.18]
]

const between = ([min, max]: [number, number]) => min + Math.random() * (max - min)

/**
 * Weather on the island. Mostly clear, with spells of rain, snow or fog.
 * It owns the precipitation effects and tells the day/night cycle how to
 * tint the sky (`influence`). Skybuds react to it through IslandLife.
 */
export class Weather {
  kind: WeatherKind = 'clear'
  /** 0..1 how established the current kind is (fades in and out) */
  intensity = 0
  private next: WeatherKind = 'clear'
  private timeLeft = between([60, 160])
  /** Pinned weather: no automatic changes */
  forced: WeatherKind | null = null
  private time = 0
  private rain: Precipitation
  private snow: Precipitation
  private sound: RainSound
  private windAngle = Math.random() * Math.PI * 2

  readonly influence: WeatherInfluence = { overcast: 0, fog: 0, haze: 0, gloom: 0, wind: 0 }

  constructor(scene: Scene, listener: AudioListener, forced: WeatherKind | null = null) {
    const counts = COUNTS[quality.tier]
    this.rain = new Precipitation('rain', counts.rain)
    this.snow = new Precipitation('snow', counts.snow)
    scene.add(this.rain.object, this.snow.object)
    this.sound = new RainSound(listener)

    if (forced) {
      this.force(forced)
      this.intensity = 1
      this.kind = forced
    } else if (Math.random() < 0.3) {
      // Sometimes visitors arrive in the middle of a spell of weather
      this.kind = this.next = this.pickSpell()
      this.intensity = 1
      this.timeLeft = between(DURATION[this.kind]) * 0.6
    }
  }

  private pickSpell(): WeatherKind {
    let r = Math.random()
    for (const [kind, odds] of SPELL_ODDS) {
      r -= odds
      if (r < 0) return kind
    }
    return 'clear'
  }

  /** Pins a weather (null goes back to the automatic schedule) */
  force(kind: WeatherKind | null) {
    this.forced = kind
    if (kind) {
      this.next = kind
    } else {
      this.timeLeft = between(DURATION[this.kind])
    }
  }

  /** 0..1 of each kind, for reactions */
  get rainAmount() {
    return this.kind === 'rain' ? this.intensity : 0
  }
  get snowAmount() {
    return this.kind === 'snow' ? this.intensity : 0
  }
  get fogAmount() {
    return this.kind === 'fog' ? this.intensity : 0
  }

  update(delta: number, target: Vector3, cameraDistance: number, pixelRatio: number, viewportHeight: number) {
    this.time += delta

    if (!this.forced) {
      this.timeLeft -= delta
      if (this.timeLeft <= 0) {
        this.next = this.kind === 'clear' ? this.pickSpell() : 'clear'
        this.timeLeft = between(DURATION[this.next])
      }
    }

    // Fade the current weather out before the next one fades in
    if (this.next !== this.kind) {
      this.intensity = Math.max(0, this.intensity - delta / 7)
      if (this.intensity === 0) this.kind = this.next
    } else if (this.kind !== 'clear') {
      this.intensity = Math.min(1, this.intensity + delta / 9)
    } else {
      this.intensity = 0
    }

    // Wind slowly veers
    this.windAngle += delta * 0.02
    const windStrength = 0.12 + this.rainAmount * 0.18
    const wx = Math.cos(this.windAngle) * windStrength
    const wz = Math.sin(this.windAngle) * windStrength
    this.rain.setWind(wx, wz)
    this.snow.setWind(wx * 0.6, wz * 0.6)

    const smooth = (x: number) => x * x * (3 - 2 * x)
    const rain = smooth(this.rainAmount)
    const snow = smooth(this.snowAmount)
    const fog = smooth(this.fogAmount)

    this.rain.update(this.time, rain, target, cameraDistance, pixelRatio, viewportHeight)
    this.snow.update(this.time, snow, target, cameraDistance, pixelRatio, viewportHeight)
    this.sound.update(delta, rain, cameraDistance)

    const i = this.influence
    i.overcast = Math.min(1, rain + snow * 0.55 + fog * 0.5)
    i.fog = fog
    i.haze = rain * 0.8 + snow * 0.6
    i.gloom = Math.min(1, rain * 0.75 + fog * 0.85)
    i.wind = rain * 1.3 + snow * 0.4
  }
}
