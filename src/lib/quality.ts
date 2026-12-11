import type { WebGLRenderer } from 'three'

/**
 * Device-aware quality settings.
 *
 * A tier is picked once at startup from what we can learn about the device
 * (GPU string, touch/mobile, memory, cores). It can be forced with
 * `?quality=low|medium|high`.
 *
 * At runtime, `AdaptiveResolution` watches the frame time and lowers or raises
 * the render pixel ratio so the scene stays smooth, which is the cheapest knob
 * with the biggest effect on fill-rate bound devices (phones, integrated GPUs).
 */

export type QualityTier = 'low' | 'medium' | 'high'

export type QualitySettings = {
  tier: QualityTier
  /** Upper bound for the render pixel ratio (clamped to devicePixelRatio) */
  maxPixelRatio: number
  /** Adaptive resolution never goes below this */
  minPixelRatio: number
  antialias: boolean
  shadowMapSize: number
  softShadows: boolean
  /** Re-render the shadow map every N frames (the sun moves slowly) */
  shadowUpdateInterval: number
  /** Real (non-shadowed) lights for lanterns / campfire. Glow sprites are always on. */
  localLights: boolean
  cloudCount: number
  fireflyCount: number
  moteCount: number
  starCount: number
}

const PRESETS: Record<QualityTier, Omit<QualitySettings, 'tier'>> = {
  high: {
    maxPixelRatio: 2,
    minPixelRatio: 1,
    antialias: true,
    shadowMapSize: 2048,
    softShadows: true,
    shadowUpdateInterval: 1,
    localLights: true,
    cloudCount: 34,
    fireflyCount: 70,
    moteCount: 90,
    starCount: 1400
  },
  medium: {
    maxPixelRatio: 1.5,
    minPixelRatio: 1,
    antialias: true,
    shadowMapSize: 1024,
    softShadows: true,
    shadowUpdateInterval: 2,
    localLights: true,
    cloudCount: 24,
    fireflyCount: 45,
    moteCount: 50,
    starCount: 900
  },
  low: {
    maxPixelRatio: 1.25,
    minPixelRatio: 0.75,
    antialias: true,
    shadowMapSize: 1024,
    softShadows: false,
    shadowUpdateInterval: 3,
    localLights: false,
    cloudCount: 14,
    fireflyCount: 25,
    moteCount: 0,
    starCount: 500
  }
}

const isMobileDevice = () => {
  const ua = navigator.userAgent
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true
  // iPadOS reports itself as a Mac
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1
}

const getGPUName = (): string => {
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl')
    if (!gl) return ''
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const name = ext
      ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return String(name || '')
  } catch {
    return ''
  }
}

const detectTier = (): QualityTier => {
  const gpu = getGPUName().toLowerCase()
  const mobile = isMobileDevice()
  const memory = (navigator as any).deviceMemory as number | undefined
  const cores = navigator.hardwareConcurrency || 4

  if (/swiftshader|llvmpipe|software|microsoft basic/.test(gpu)) return 'low'
  if (memory !== undefined && memory <= 2) return 'low'

  if (mobile) {
    // Recent Apple GPUs and Adreno 6xx/7xx+ handle the medium preset fine
    if (/apple/.test(gpu)) return 'medium'
    const adreno = gpu.match(/adreno[^\d]*(\d{3})/)
    if (adreno && parseInt(adreno[1]) >= 640) return 'medium'
    if (/mali-g(7[1-9]|[89]\d|[1-9]\d\d)|immortalis|xclipse/.test(gpu)) return 'medium'
    return 'low'
  }

  if (/nvidia|geforce|rtx|gtx|radeon(?!.*vega)|\bamd\b|apple m\d|apple gpu/.test(gpu)) {
    return cores >= 4 ? 'high' : 'medium'
  }
  // Integrated desktop GPUs (Intel UHD/Iris, Vega iGPU, unknown)
  return 'medium'
}

const readOverride = (): QualityTier | null => {
  const value = new URLSearchParams(window.location.search).get('quality')
  if (value === 'low' || value === 'medium' || value === 'high') return value
  return null
}

const tier = readOverride() ?? detectTier()

export const quality: QualitySettings = { tier, ...PRESETS[tier] }

/**
 * Lowers the pixel ratio when frames are slow and raises it back when there is
 * headroom. Changes are rate-limited so it never oscillates visibly.
 */
export class AdaptiveResolution {
  private samples: number[] = []
  private cooldown = 4 // seconds before the first decision (shader compile, loading...)
  private current: number
  private ceiling: number
  private readonly max: number
  private readonly min: number
  /** Set when lowering the resolution did not help (vsync capped at 30Hz, CPU bound...) */
  private locked = false
  private lastDecision: { from: number; fps: number } | null = null

  constructor(private renderer: WebGLRenderer) {
    this.max = Math.min(window.devicePixelRatio || 1, quality.maxPixelRatio)
    this.min = Math.min(this.max, quality.minPixelRatio)
    this.current = this.max
    this.ceiling = this.max
    renderer.setPixelRatio(this.current)
  }

  get pixelRatio() {
    return this.current
  }

  update(delta: number) {
    // Ignore hitches from tab switches / GC pauses
    if (delta <= 0 || delta > 0.25) return
    this.samples.push(delta)
    this.cooldown -= delta
    if (this.cooldown > 0 || this.samples.length < 60) return

    const avg = this.samples.reduce((a, b) => a + b, 0) / this.samples.length
    const fps = 1 / avg
    this.samples.length = 0
    this.cooldown = 1.5

    // Check whether the previous downgrade actually improved things
    if (this.lastDecision) {
      const gained = fps / this.lastDecision.fps
      if (gained < 1.08 && this.current < this.lastDecision.from) {
        // Not fill-rate bound: restore and stop fiddling
        this.apply(this.lastDecision.from)
        this.locked = true
      }
      this.lastDecision = null
      return
    }

    if (this.locked) return

    if (fps < 48 && this.current > this.min) {
      this.lastDecision = { from: this.current, fps }
      this.apply(Math.max(this.min, this.current - 0.25))
      // A level that was too slow once will be too slow again: never go back up to it
      this.ceiling = this.current
    } else if (fps > 58 && this.current < this.ceiling) {
      this.apply(Math.min(this.ceiling, this.current + 0.25))
      this.cooldown = 4
    }
  }

  private apply(ratio: number) {
    if (ratio === this.current) return
    this.current = ratio
    this.renderer.setPixelRatio(ratio)
  }
}
