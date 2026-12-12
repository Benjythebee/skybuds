import {
  BoxGeometry,
  CanvasTexture,
  CylinderGeometry,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  NearestFilter,
  Object3D,
  SRGBColorSpace,
  TorusGeometry,
  Vector3
} from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { World } from '../World'

/**
 * Extra props placed on the island in code (not in island.glb): stools by
 * the campfire, a lounger under a parasol on the beach, a picnic blanket.
 *
 * They are added to World.meshesExcludingIsland like the island's own
 * props, so walkers avoid them and IslandLife finds them by name:
 * `M_Stool*` are seats by the fire, `M_Swimming*` loungers, `M_Umbrella*`
 * dry spots in the rain, `M_Picnic_Blanket` a place to sit for a picnic.
 *
 * Positions are world x/z (the height comes from the ground); the y
 * rotation is in radians.
 */

type Placement = { x: number; z: number; yaw?: number }

const STOOLS: Placement[] = [
  { x: -1.31, z: 3.04 },
  { x: -1.23, z: 2.44 }
]
/** A copy of the island's swimming chair, feet toward the sea (west) */
const BEACH_LOUNGER: Placement = { x: -6.62, z: 0.58, yaw: -Math.PI / 2 }
/** A copy of the island's beach umbrella, shading the lounger's head end */
const BEACH_PARASOL: Placement = { x: -6.5, z: 0.84 }
const PICNIC: Placement = { x: -4, z: -0.5, yaw: 0.35 }

const STOOL_HEIGHT = 0.07
const STOOL_RADIUS = 0.034

export function addIslandProps(world: World): Mesh[] {
  const added: Mesh[] = []
  const add = (mesh: Mesh) => {
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.matrixAutoUpdate = false
    mesh.updateMatrix()
    mesh.updateMatrixWorld(true)
    world.scene.add(mesh)
    added.push(mesh)
  }
  const groundAt = (p: Placement) => {
    const y = world.getGroundHeight(p.x, p.z)
    return y === null ? null : new Vector3(p.x, y, p.z)
  }

  // Tree-stump stools around the campfire
  const bark = new MeshStandardMaterial({ color: 0x6b4428, roughness: 0.95, flatShading: true })
  const rings = new MeshStandardMaterial({ map: ringTexture(), roughness: 0.85 })
  const stool = new CylinderGeometry(STOOL_RADIUS, STOOL_RADIUS * 1.18, STOOL_HEIGHT, 7)
  stool.translate(0, STOOL_HEIGHT / 2, 0)
  STOOLS.forEach((placement, i) => {
    const ground = groundAt(placement)
    if (!ground) return
    // Cylinder groups: side, top, bottom
    const mesh = new Mesh(stool, [bark, rings, bark])
    mesh.name = `M_Stool_${i + 1}`
    // Sunk a little so it sits flush on uneven ground
    mesh.position.copy(ground).setY(ground.y - 0.005)
    mesh.rotation.y = i * 1.3
    add(mesh)
  })

  // Copies of the island's own lounger and umbrella, for the same look
  const copy = (sourceName: RegExp, name: string, placement: Placement) => {
    const source = world.meshesExcludingIsland.find((m) => sourceName.test(m.name))
    const ground = groundAt(placement)
    if (!source || !ground) return
    // Move the source's footprint (its center on the ground) to the placement
    const center = new Vector3()
    source.geometry.computeBoundingBox()
    source.geometry.boundingBox!.getCenter(center).applyMatrix4(source.matrixWorld)
    const sourceGround = world.getGroundHeight(center.x, center.z) ?? center.y
    const matrix = new Matrix4()
      .makeTranslation(ground.x, ground.y, ground.z)
      .multiply(new Matrix4().makeRotationY(placement.yaw ?? 0))
      .multiply(new Matrix4().makeTranslation(-center.x, -sourceGround, -center.z))
      .multiply(source.matrixWorld)
    const mesh = new Mesh(source.geometry, source.material)
    mesh.name = name
    matrix.decompose(mesh.position, mesh.quaternion, mesh.scale)
    add(mesh)
  }
  copy(/^M_Swimming/, 'M_Swimming_Chair_Beach', BEACH_LOUNGER)
  copy(/^M_Umbrella/, 'M_Umbrella_Beach', BEACH_PARASOL)

  // Picnic blanket with a basket on it
  const picnic = groundAt(PICNIC)
  if (picnic) {
    const holder = new Object3D()
    holder.position.copy(picnic)
    holder.rotation.y = PICNIC.yaw ?? 0
    holder.updateMatrixWorld(true)
    const place = (mesh: Mesh, x: number, y: number, z: number) => {
      const p = new Vector3(x, y, z).applyMatrix4(holder.matrixWorld)
      mesh.position.copy(p)
      mesh.rotation.y = holder.rotation.y
      add(mesh)
    }
    const blanket = new Mesh(
      new BoxGeometry(0.34, 0.004, 0.26),
      new MeshStandardMaterial({ map: checkerTexture(), roughness: 1 })
    )
    blanket.name = 'M_Picnic_Blanket'
    place(blanket, 0, 0.003, 0)
    blanket.castShadow = false

    const wicker = new MeshStandardMaterial({ color: 0xc8955a, roughness: 0.9, flatShading: true })
    const box = new BoxGeometry(0.06, 0.035, 0.04)
    box.translate(0, 0.0175, 0)
    const handle = new TorusGeometry(0.022, 0.003, 4, 10, Math.PI)
    handle.translate(0, 0.035, 0)
    const basket = new Mesh(mergeGeometries([box.toNonIndexed(), handle.toNonIndexed()])!, wicker)
    basket.name = 'M_Picnic_Basket'
    place(basket, 0.1, 0.004, -0.07)
  }

  world.meshesExcludingIsland.push(...added)
  return added
}

/** Red and white gingham */
function checkerTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 16
  const ctx = canvas.getContext('2d')!
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      ctx.fillStyle = (x + y) % 2 ? '#f4efe6' : '#d9483b'
      ctx.fillRect(x * 2, y * 2, 2, 2)
    }
  }
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  texture.magFilter = NearestFilter
  return texture
}

/** Tree rings for the top of the stools */
function ringTexture() {
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#d8b07a'
  ctx.fillRect(0, 0, size, size)
  ctx.strokeStyle = '#a97b4a'
  ctx.lineWidth = 2
  for (let r = 6; r < size / 2; r += 7) {
    ctx.beginPath()
    ctx.arc(size / 2 + 1, size / 2 - 1, r, 0, Math.PI * 2)
    ctx.stroke()
  }
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return texture
}
