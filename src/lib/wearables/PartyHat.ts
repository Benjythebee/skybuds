import {
  CanvasTexture,
  ConeGeometry,
  IcosahedronGeometry,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  SRGBColorSpace
} from 'three'
import type { Walker } from '../Walker'

/**
 * Birthday hat, worn on the anniversary of a Skybud's mint.
 *
 * It is not an on-chain wearable (not in ITEMS_LIST) and only a few Skybuds
 * wear one at a time, so it is a plain mesh rather than an instanced one.
 * It follows the head bone exactly like Wearable does (holder transform =
 * the bone's local matrix, see Wearable.updateRotPosition).
 */

/** Hat size and placement in the head bone's space (same units as ITEMS_LIST nudges) */
const HEIGHT = 0.78
const RADIUS = 0.3
const NUDGE = { x: 0, y: 0.2, z: 0.12 }
/** Tilted a little to the side, for fun */
const TILT = 0.18

const PALETTES = [
  ['#ff6fa8', '#ffe066', '#ffffff'],
  ['#4fc3f7', '#ffd54f', '#ffffff'],
  ['#9c7bff', '#7ce3b4', '#ffffff']
]

let shared: { cone: ConeGeometry; pompom: IcosahedronGeometry; materials: MeshStandardMaterial[]; pompoms: MeshStandardMaterial[] } | null = null

const stripeTexture = ([a, b, dots]: string[]) => {
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = a
  ctx.fillRect(0, 0, size, size)
  // Diagonal stripes (they wrap into a spiral on the cone)
  ctx.fillStyle = b
  for (let i = -size; i < size * 2; i += 16) {
    ctx.beginPath()
    ctx.moveTo(i, 0)
    ctx.lineTo(i + 8, 0)
    ctx.lineTo(i + 8 - size, size)
    ctx.lineTo(i - size, size)
    ctx.fill()
  }
  ctx.fillStyle = dots
  for (let i = 0; i < 6; i++) {
    ctx.beginPath()
    ctx.arc(8 + ((i * 23) % 56), 10 + ((i * 37) % 48), 2.5, 0, Math.PI * 2)
    ctx.fill()
  }
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return texture
}

const getShared = () => {
  if (shared) return shared
  // Base of the cone at y = 0, tip at y = HEIGHT
  const cone = new ConeGeometry(RADIUS, HEIGHT, 10, 1, true)
  cone.translate(0, HEIGHT / 2, 0)
  const pompom = new IcosahedronGeometry(RADIUS * 0.32, 0)
  pompom.translate(0, HEIGHT, 0)
  shared = {
    cone,
    pompom,
    materials: PALETTES.map(
      (p) => new MeshStandardMaterial({ map: stripeTexture(p), roughness: 0.7, side: 2 })
    ),
    pompoms: PALETTES.map(
      (p) => new MeshStandardMaterial({ color: p[1], roughness: 0.9, flatShading: true })
    )
  }
  return shared
}

export class PartyHat {
  private holder = new Object3D()
  private hat = new Object3D()

  constructor(private walker: Walker) {
    const { cone, pompom, materials, pompoms } = getShared()
    const variant = walker.walkerInfo.tokenId % PALETTES.length
    const coneMesh = new Mesh(cone, materials[variant])
    const pompomMesh = new Mesh(pompom, pompoms[variant])
    coneMesh.castShadow = true
    this.hat.add(coneMesh, pompomMesh)
    this.hat.position.set(NUDGE.x, NUDGE.y, NUDGE.z)
    this.hat.rotation.set(0.12, 0, TILT)
    this.holder.add(this.hat)

    walker.getBone('head')?.add(this.holder)

    // The party hat replaces any hat the Skybud wears
    const hat = walker.hatWearables?.['Hats']
    if (hat) hat.hidden = true
  }

  /** Call after the scene's world matrices are up to date (render loop) */
  update() {
    const bone = this.walker.getBone('head')
    if (!bone) return
    bone.matrix.decompose(this.holder.position, this.holder.quaternion, this.holder.scale)
    this.holder.updateMatrixWorld(true)
  }

  dispose() {
    this.holder.removeFromParent()
    const hat = this.walker.hatWearables?.['Hats']
    if (hat) hat.hidden = false
  }
}
