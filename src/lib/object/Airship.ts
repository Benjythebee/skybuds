import {
  BoxGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  Material,
  Mesh,
  MeshStandardMaterial,
  MeshStandardMaterialParameters,
  SphereGeometry,
  TorusGeometry,
  Vector3
} from 'three'
import { Glow } from '../atmosphere/Glow'

/** Where the flight starts and ends, measured from the island's center */
const PATH_RADIUS = 60
const SPEED = 1.6

/**
 * A little blimp that drifts past the island every few minutes. Built from a
 * handful of flat-shaded primitives so it matches the low-poly island without
 * a model file. Windows and a tail light glow when the lamps are on.
 */
export class Airship {
  readonly group = new Group()
  private body = new Group()
  private propeller: Group
  private windows: MeshStandardMaterial
  private materials: Material[] = []
  private windowGlow: Glow
  private tailLight: Glow
  private from = new Vector3()
  private to = new Vector3()
  private traveled = 0
  private distance = 1
  private cooldown = 45 + Math.random() * 60
  active = false
  /** Called when a new pass starts */
  onDeparture: (() => void) | null = null
  private elapsed = 0

  constructor() {
    this.group.name = 'airship'
    this.group.visible = false

    const mat = (color: string, extra: MeshStandardMaterialParameters = {}) => {
      const m = new MeshStandardMaterial({ color, flatShading: true, roughness: 0.8, ...extra })
      this.materials.push(m)
      return m
    }
    const envelopeMat = mat('#f3e7cf')
    const stripeMat = mat('#e0574f')
    const woodMat = mat('#8a5a3c')
    const finMat = mat('#e0574f')
    const metalMat = mat('#4a4f5a', { roughness: 0.5, metalness: 0.3 })
    this.windows = mat('#2c3550', { emissive: new Color('#ffc46b'), emissiveIntensity: 0 })

    const add = (mesh: Mesh, parent: Group = this.body) => {
      mesh.castShadow = true
      parent.add(mesh)
      return mesh
    }

    // Envelope, nose pointing +x
    const envelope = add(new Mesh(new SphereGeometry(1, 14, 8), envelopeMat))
    envelope.scale.set(1.05, 0.42, 0.42)
    // Two red bands
    for (const x of [-0.35, 0.3]) {
      const band = add(new Mesh(new TorusGeometry(1, 0.05, 4, 16), stripeMat))
      band.rotation.y = Math.PI / 2
      const r = Math.sqrt(1 - (x / 1.05) ** 2)
      band.scale.set(0.425 * r, 0.425 * r, 1)
      band.position.x = x
    }
    // Tail fins
    for (let i = 0; i < 4; i++) {
      const fin = add(new Mesh(new BoxGeometry(0.32, 0.26, 0.025), finMat))
      fin.position.set(-0.88, 0, 0)
      fin.rotation.x = (i * Math.PI) / 2
      fin.geometry.translate(0, 0.2, 0)
    }
    // Gondola with lit windows
    const gondola = add(new Mesh(new BoxGeometry(0.46, 0.13, 0.16), woodMat))
    gondola.position.set(0.05, -0.5, 0)
    const windows = add(new Mesh(new BoxGeometry(0.36, 0.05, 0.17), this.windows))
    windows.position.set(0.05, -0.49, 0)
    for (const z of [-0.06, 0.06]) {
      for (const x of [-0.12, 0.22]) {
        const rope = add(new Mesh(new CylinderGeometry(0.006, 0.006, 0.16, 3), metalMat))
        rope.position.set(x, -0.38, z)
      }
    }
    // Propeller at the back of the gondola
    this.propeller = new Group()
    this.propeller.position.set(-0.22, -0.5, 0)
    const hub = add(new Mesh(new ConeGeometry(0.025, 0.06, 5), metalMat), this.propeller)
    hub.rotation.z = Math.PI / 2
    for (let i = 0; i < 3; i++) {
      const blade = add(new Mesh(new BoxGeometry(0.01, 0.16, 0.035), woodMat), this.propeller)
      blade.geometry.translate(0, 0.08, 0)
      blade.rotation.x = (i * Math.PI * 2) / 3
    }
    this.body.add(this.propeller)

    this.windowGlow = new Glow('#ffc46b', 0.9, 0.6)
    this.windowGlow.sprite.position.set(0.05, -0.5, 0)
    this.body.add(this.windowGlow.sprite)
    this.tailLight = new Glow('#ff4a3a', 0.35, 1)
    this.tailLight.sprite.position.set(-1.1, 0.25, 0)
    this.body.add(this.tailLight.sprite)

    this.group.add(this.body)
    this.group.scale.setScalar(1.1)
  }

  get position() {
    return this.group.position
  }

  /** Starts a pass now (a random line across the sky near the island) */
  launch() {
    const a = Math.random() * Math.PI * 2
    const b = a + Math.PI + (Math.random() - 0.5) * 1.1
    const altitude = 4.6 + Math.random() * 2
    // Offset so it usually passes beside the island rather than straight over the lighthouse
    const offset = (Math.random() - 0.5) * 14
    const side = new Vector3(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(offset)
    this.from.set(Math.cos(a) * PATH_RADIUS, altitude, Math.sin(a) * PATH_RADIUS).add(side)
    this.to.set(Math.cos(b) * PATH_RADIUS, altitude + (Math.random() - 0.5), Math.sin(b) * PATH_RADIUS).add(side)
    this.distance = this.from.distanceTo(this.to)
    this.traveled = 0
    this.active = true
    this.group.visible = true
    // Face the direction of travel (nose is +x)
    const dir = this.to.clone().sub(this.from)
    this.group.rotation.set(0, Math.atan2(-dir.z, dir.x), 0)
    this.onDeparture?.()
  }

  private setOpacity(opacity: number) {
    const transparent = opacity < 0.999
    for (const m of this.materials) {
      if (m.transparent !== transparent) {
        m.transparent = transparent
        m.needsUpdate = true
      }
      m.opacity = opacity
    }
  }

  /** @param lampFactor 0..1 how lit the lamps should be (night, gloomy weather) */
  update(delta: number, lampFactor: number) {
    this.elapsed += delta
    if (!this.active) {
      this.cooldown -= delta
      if (this.cooldown <= 0) {
        this.cooldown = 150 + Math.random() * 180
        this.launch()
      }
      if (!this.active) return
    }

    this.traveled += SPEED * delta
    const t = this.traveled / this.distance
    if (t >= 1) {
      this.active = false
      this.group.visible = false
      return
    }
    this.group.position.lerpVectors(this.from, this.to, t)
    // Gentle bob and roll
    this.group.position.y += Math.sin(this.elapsed * 0.7) * 0.12
    this.body.rotation.x = Math.sin(this.elapsed * 0.5) * 0.04
    this.body.rotation.z = Math.sin(this.elapsed * 0.35) * 0.03
    this.propeller.rotation.x += delta * 14

    // Fade in and out at the far ends of the path
    const fade = Math.min(1, t / 0.12, (1 - t) / 0.12)
    this.setOpacity(fade)

    this.windows.emissiveIntensity = lampFactor * 1.4
    this.windowGlow.setStrength(lampFactor * fade)
    // Navigation light blinks
    const blink = Math.sin(this.elapsed * 3.2) > 0.6 ? 1 : 0
    this.tailLight.setStrength(blink * Math.max(0.35, lampFactor) * fade)
  }
}
