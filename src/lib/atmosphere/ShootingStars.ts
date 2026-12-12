import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Camera,
  Mesh,
  ShaderMaterial,
  Vector3
} from 'three'

/** Distance of the streak from the camera (inside the sky dome, before the far plane) */
const DISTANCE = 300
const _side = new Vector3()
const _head = new Vector3()
const _tail = new Vector3()
const _toCamera = new Vector3()
const _up = new Vector3()

/**
 * Now and then on a clear night, a shooting star streaks across the sky.
 * A single ribbon (4 vertices rewritten each frame) that follows the camera
 * like the sky does. `onStar` lets the Skybuds look up and wave.
 */
export class ShootingStars {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>
  private positions: BufferAttribute
  private cooldown = 8 + Math.random() * 15
  private active = false
  private age = 0
  private duration = 1
  /** Unit directions (from the viewer) of where it starts and ends */
  private from = new Vector3()
  private to = new Vector3()
  private length = 30
  onStar: ((direction: Vector3) => void) | null = null

  constructor() {
    const geometry = new BufferGeometry()
    this.positions = new BufferAttribute(new Float32Array(4 * 3), 3)
    geometry.setAttribute('position', this.positions)
    // x: 0 at the tail, 1 at the head; y: -1..1 across the ribbon
    geometry.setAttribute('aUv', new BufferAttribute(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), 2))
    geometry.setIndex([0, 2, 1, 2, 3, 1])

    const material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      fog: false,
      uniforms: { uOpacity: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec2 aUv;
        varying vec2 vUv;
        void main() {
          vUv = aUv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          float along = pow(vUv.x, 2.2);
          float across = 1.0 - abs(vUv.y);
          // Bright white-gold head, bluish tail
          vec3 color = mix(vec3(0.55, 0.7, 1.0), vec3(1.0, 0.96, 0.85), along);
          float a = along * across * across * uOpacity;
          gl_FragColor = vec4(color * a * 1.6, 1.0);
        }`
    })
    this.mesh = new Mesh(geometry, material)
    this.mesh.name = 'shooting_star'
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = -7
    this.mesh.visible = false
  }

  /** Starts one now, in the upper part of the view (where the sky usually is) */
  launch(camera: Camera) {
    camera.updateMatrixWorld()
    this.from
      .set((Math.random() * 2 - 1) * 0.65, 0.35 + Math.random() * 0.5, 0.5)
      .unproject(camera)
      .sub(camera.position)
      .normalize()
    // Falls diagonally across the screen, mostly sideways and a little down
    _side.setFromMatrixColumn(camera.matrixWorld, 0).normalize()
    const sideways = (Math.random() < 0.5 ? -1 : 1) * (0.12 + Math.random() * 0.1)
    this.to
      .copy(this.from)
      .addScaledVector(_side, sideways)
      .addScaledVector(_up.setFromMatrixColumn(camera.matrixWorld, 1).normalize(), -0.05 - Math.random() * 0.07)
      .normalize()
    this.duration = 0.8 + Math.random() * 0.6
    this.length = 18 + Math.random() * 18
    this.age = 0
    this.active = true
    this.mesh.visible = true
    this.onStar?.(this.from.clone().lerp(this.to, 0.5).normalize())
  }

  /**
   * @param starVisibility 0..1, how visible stars are (night and clear skies)
   */
  update(delta: number, camera: Camera, starVisibility: number) {
    if (!this.active) {
      if (starVisibility < 0.6) return
      this.cooldown -= delta
      if (this.cooldown <= 0) {
        this.cooldown = 14 + Math.random() * 30
        this.launch(camera)
      }
      if (!this.active) return
    }

    this.age += delta
    const t = this.age / this.duration
    if (t >= 1) {
      this.active = false
      this.mesh.visible = false
      return
    }
    this.mesh.position.copy(camera.position)
    this.mesh.updateMatrix()

    // Head moves along the arc, the tail grows then catches up
    const eased = 1 - Math.pow(1 - t, 2)
    _head.copy(this.from).lerp(this.to, eased).normalize().multiplyScalar(DISTANCE)
    // Tail length is an angle; convert it to a fraction of the path
    const span = Math.max(1e-3, this.from.distanceTo(this.to))
    const tailT = Math.max(0, eased - (this.length / DISTANCE / span) * Math.min(1, t * 3))
    _tail.copy(this.from).lerp(this.to, tailT).normalize().multiplyScalar(DISTANCE)

    // Ribbon width perpendicular to both the streak and the view
    _toCamera.copy(_head).normalize()
    _side.subVectors(_head, _tail).cross(_toCamera).normalize().multiplyScalar(0.8)

    const p = this.positions
    p.setXYZ(0, _tail.x - _side.x * 0.3, _tail.y - _side.y * 0.3, _tail.z - _side.z * 0.3)
    p.setXYZ(1, _tail.x + _side.x * 0.3, _tail.y + _side.y * 0.3, _tail.z + _side.z * 0.3)
    p.setXYZ(2, _head.x - _side.x, _head.y - _side.y, _head.z - _side.z)
    p.setXYZ(3, _head.x + _side.x, _head.y + _side.y, _head.z + _side.z)
    p.needsUpdate = true

    // Flash in, fade out
    const fade = Math.min(1, t * 8) * (1 - Math.pow(t, 3))
    this.mesh.material.uniforms.uOpacity.value = fade * starVisibility
  }
}
