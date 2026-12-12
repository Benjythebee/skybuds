import { BufferGeometry, CylinderGeometry, Group, Matrix4, Mesh, MeshStandardMaterial } from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { CharacterState, Walker } from '../Walker'

/**
 * A pair of binoculars held up to the eyes. Not an on-chain wearable:
 * IslandLife hands them to a Skybud for a look-out at the top of the
 * lighthouse. They follow the head bone (so they stay on the eyes whatever
 * the clip does) and only show while the Binoculars clip plays; the clip
 * brings the hands up to them.
 */

/** In the head bone's space (armature units, +Z forward, +Y up): the eyes are at y≈0.2, x≈±0.12 */
const OFFSET = new Matrix4().makeTranslation(0, 0.2, 0.3)
const BARREL_LENGTH = 0.26
const BARREL_RADIUS = 0.085
const SPACING = 0.115

let shared: { body: BufferGeometry; rims: BufferGeometry; bodyMaterial: MeshStandardMaterial; rimMaterial: MeshStandardMaterial } | null = null

const getShared = () => {
  if (shared) return shared
  const body: BufferGeometry[] = []
  const rims: BufferGeometry[] = []
  for (const side of [-1, 1]) {
    // Barrels along +Z, eyepieces at z=0, wider lenses at the front
    const barrel = new CylinderGeometry(BARREL_RADIUS * 1.12, BARREL_RADIUS, BARREL_LENGTH, 10)
    barrel.rotateX(Math.PI / 2)
    barrel.translate(side * SPACING, 0, BARREL_LENGTH / 2 + 0.04)
    const eyepiece = new CylinderGeometry(BARREL_RADIUS * 0.7, BARREL_RADIUS * 0.7, 0.06, 8)
    eyepiece.rotateX(Math.PI / 2)
    eyepiece.translate(side * SPACING, 0, 0.02)
    body.push(barrel.toNonIndexed(), eyepiece.toNonIndexed())
    const rim = new CylinderGeometry(BARREL_RADIUS * 1.22, BARREL_RADIUS * 1.22, 0.04, 10)
    rim.rotateX(Math.PI / 2)
    rim.translate(side * SPACING, 0, BARREL_LENGTH + 0.04)
    rims.push(rim.toNonIndexed())
  }
  // The hinge between the barrels
  const bridge = new CylinderGeometry(0.035, 0.035, BARREL_LENGTH * 0.7, 6)
  bridge.rotateX(Math.PI / 2)
  bridge.translate(0, 0.02, BARREL_LENGTH * 0.5 + 0.04)
  rims.push(bridge.toNonIndexed())
  shared = {
    body: mergeGeometries(body)!,
    rims: mergeGeometries(rims)!,
    bodyMaterial: new MeshStandardMaterial({ color: 0x24282f, roughness: 0.55, flatShading: true }),
    rimMaterial: new MeshStandardMaterial({ color: 0xc9a24a, roughness: 0.35, metalness: 0.6, flatShading: true })
  }
  return shared
}

export class Binoculars {
  private group = new Group()
  private meshes: Mesh[]

  constructor(private walker: Walker) {
    const s = getShared()
    this.meshes = [new Mesh(s.body, s.bodyMaterial), new Mesh(s.rims, s.rimMaterial)]
    for (const mesh of this.meshes) {
      mesh.matrixAutoUpdate = false
      mesh.frustumCulled = false
      mesh.castShadow = true
      this.group.add(mesh)
    }
    this.group.matrixAutoUpdate = false
    this.group.visible = false
    walker.scene.add(this.group)
  }

  /** Call after the scene's world matrices are up to date (render loop) */
  update() {
    const head = this.walker.getBone('head')
    const visible =
      !!head && this.walker.object.visible && this.walker.currentState === CharacterState.BINOCULARS
    this.group.visible = visible
    if (!visible) return
    for (const mesh of this.meshes) {
      mesh.matrix.multiplyMatrices(head.matrixWorld, OFFSET)
      mesh.matrixWorld.copy(mesh.matrix)
    }
  }

  dispose() {
    this.group.removeFromParent()
  }
}

