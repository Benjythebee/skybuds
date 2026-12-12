import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  Points,
  ShaderMaterial,
  Vector3
} from 'three'

const MAX = 400
const COLORS = ['#ff6fa8', '#ffe066', '#4fc3f7', '#7ce3b4', '#9c7bff', '#ff8a3a'].map((c) => new Color(c))

/**
 * Little bursts of confetti (birthday parties). One pooled Points object; the
 * CPU only simulates while some confetti is in the air.
 */
export class Confetti {
  readonly points: Points<BufferGeometry, ShaderMaterial>
  private positions: BufferAttribute
  private alphas: BufferAttribute
  private velocities = new Float32Array(MAX * 3)
  private life = new Float32Array(MAX)
  private next = 0
  private alive = 0

  constructor() {
    const geometry = new BufferGeometry()
    this.positions = new BufferAttribute(new Float32Array(MAX * 3), 3)
    this.positions.setUsage(DynamicDrawUsage)
    this.alphas = new BufferAttribute(new Float32Array(MAX), 1)
    this.alphas.setUsage(DynamicDrawUsage)
    const colors = new Float32Array(MAX * 3)
    const seeds = new Float32Array(MAX)
    for (let i = 0; i < MAX; i++) {
      COLORS[i % COLORS.length].toArray(colors, i * 3)
      seeds[i] = Math.random()
    }
    geometry.setAttribute('position', this.positions)
    geometry.setAttribute('aAlpha', this.alphas)
    geometry.setAttribute('aColor', new BufferAttribute(colors, 3))
    geometry.setAttribute('aSeed', new BufferAttribute(seeds, 1))

    const material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uScale: { value: 600 }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        attribute vec3 aColor;
        attribute float aSeed;
        uniform float uScale;
        uniform float uTime;
        varying float vAlpha;
        varying vec3 vColor;
        varying float vFlip;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = max(1.5, 0.022 * uScale / max(0.05, -mv.z));
          vAlpha = aAlpha;
          vColor = aColor;
          // Paper tumbling: squash the square over time
          vFlip = abs(sin(uTime * (6.0 + aSeed * 8.0) + aSeed * 20.0));
        }`,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        varying vec3 vColor;
        varying float vFlip;
        void main() {
          vec2 p = gl_PointCoord - 0.5;
          if (abs(p.y) > 0.5 * max(0.2, vFlip) || abs(p.x) > 0.35) discard;
          gl_FragColor = vec4(vColor, vAlpha);
          #include <colorspace_fragment>
        }`
    })
    this.points = new Points(geometry, material)
    this.points.name = 'confetti'
    this.points.frustumCulled = false
    this.points.visible = false
    geometry.setDrawRange(0, MAX)
  }

  burst(at: Vector3, count = 90) {
    for (let n = 0; n < count; n++) {
      const i = this.next
      this.next = (this.next + 1) % MAX
      if (this.life[i] <= 0) this.alive++
      this.positions.setXYZ(i, at.x, at.y, at.z)
      const a = Math.random() * Math.PI * 2
      const spread = 0.35 + Math.random() * 0.6
      this.velocities[i * 3] = Math.cos(a) * spread
      this.velocities[i * 3 + 1] = 1.1 + Math.random() * 1.1
      this.velocities[i * 3 + 2] = Math.sin(a) * spread
      this.life[i] = 2.2 + Math.random() * 1.2
    }
    this.points.visible = true
  }

  update(delta: number, viewportHeight: number, pixelRatio: number) {
    if (this.alive <= 0) {
      this.points.visible = false
      return
    }
    const u = this.points.material.uniforms
    u.uTime.value += delta
    u.uScale.value = (viewportHeight * pixelRatio) / (2 * Math.tan((30 * Math.PI) / 360))
    const p = this.positions.array as Float32Array
    const v = this.velocities
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue
      this.life[i] -= delta
      if (this.life[i] <= 0) {
        this.alive--
        this.alphas.setX(i, 0)
        continue
      }
      // Gravity, then air drag makes the paper flutter down slowly
      v[i * 3 + 1] -= 3.2 * delta
      const drag = Math.exp(-2.6 * delta)
      v[i * 3] *= drag
      v[i * 3 + 1] = Math.max(v[i * 3 + 1] * drag, -0.35)
      v[i * 3 + 2] *= drag
      p[i * 3] += (v[i * 3] + Math.sin(this.life[i] * 7 + i) * 0.08) * delta
      p[i * 3 + 1] += v[i * 3 + 1] * delta
      p[i * 3 + 2] += v[i * 3 + 2] * delta
      this.alphas.setX(i, Math.min(1, this.life[i] * 1.5))
    }
    this.positions.needsUpdate = true
    this.alphas.needsUpdate = true
  }
}
