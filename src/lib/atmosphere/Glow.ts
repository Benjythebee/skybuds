import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
  Texture
} from 'three'

let glowTexture: Texture | null = null

/** Soft radial falloff, generated once and shared by every glow */
export const getGlowTexture = () => {
  if (glowTexture) return glowTexture
  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  g.addColorStop(0, 'rgba(255,255,255,1)')
  g.addColorStop(0.12, 'rgba(255,255,255,0.75)')
  g.addColorStop(0.35, 'rgba(255,255,255,0.22)')
  g.addColorStop(0.65, 'rgba(255,255,255,0.06)')
  g.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, size, size)
  glowTexture = new CanvasTexture(canvas)
  glowTexture.colorSpace = SRGBColorSpace
  return glowTexture
}

/**
 * A camera-facing additive halo. This is the cheap stand-in for bloom: it
 * makes lanterns and fires feel warm on every device without a post pass.
 */
export class Glow {
  readonly sprite: Sprite
  private material: SpriteMaterial
  baseScale: number
  baseOpacity: number

  constructor(color: Color | string, scale = 0.6, opacity = 0.9) {
    this.material = new SpriteMaterial({
      map: getGlowTexture(),
      color: new Color(color),
      blending: AdditiveBlending,
      transparent: true,
      depthWrite: false,
      fog: false,
      opacity: 0
    })
    this.sprite = new Sprite(this.material)
    this.sprite.name = 'glow'
    this.sprite.renderOrder = 2
    this.baseScale = scale
    this.baseOpacity = opacity
    this.sprite.scale.setScalar(scale)
  }

  /** @param strength 0..1 (night factor * flicker) */
  setStrength(strength: number) {
    const s = Math.max(0, strength)
    this.material.opacity = this.baseOpacity * Math.min(1, s)
    this.sprite.visible = s > 0.01
    this.sprite.scale.setScalar(this.baseScale * (0.85 + 0.15 * Math.min(1.5, s)))
  }
}
