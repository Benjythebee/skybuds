import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Quaternion,
  Vector3
} from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

/** Deterministic pseudo random so every visitor gets the same sky */
const mulberry32 = (seed: number) => () => {
  seed |= 0
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/**
 * Builds one faceted cloud out of a few lumpy icosahedrons, with a baked
 * vertex-color gradient (bright top, cool shaded belly).
 */
const buildCloudGeometry = (rand: () => number, puffs: number) => {
  const parts: BufferGeometry[] = []
  for (let i = 0; i < puffs; i++) {
    const radius = 0.55 + rand() * 0.55 - Math.abs(i - (puffs - 1) / 2) * 0.12
    const puff = new IcosahedronGeometry(radius, 1)
    const x = (i - (puffs - 1) / 2) * 0.75 + (rand() - 0.5) * 0.3
    const y = (rand() - 0.3) * 0.35
    const z = (rand() - 0.5) * 0.6
    // Squash the bottom a little so clouds sit "flat"
    puff.scale(1, 0.8, 0.9)
    puff.translate(x, y, z)
    parts.push(puff.toNonIndexed())
    puff.dispose()
  }
  const geometry = mergeGeometries(parts)!
  parts.forEach((p) => p.dispose())

  // Wobble vertices by a hash of their position so shared corners stay shared
  const pos = geometry.getAttribute('position') as BufferAttribute
  const v = new Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i)
    const h = Math.sin(v.x * 12.9898 + v.y * 78.233 + v.z * 37.719) * 43758.5453
    const n = (h - Math.floor(h) - 0.5) * 0.14
    v.multiplyScalar(1 + n)
    v.y = Math.max(v.y, -0.32) // flat-ish bottom
    pos.setXYZ(i, v.x, v.y, v.z)
  }

  const top = new Color('#ffffff')
  const belly = new Color('#c9d3ea')
  const colors = new Float32Array(pos.count * 3)
  const c = new Color()
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i)
    c.copy(belly).lerp(top, Math.min(1, Math.max(0, (y + 0.3) / 0.9)))
    colors.set([c.r, c.g, c.b], i * 3)
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  return geometry
}

type Layer = {
  mesh: InstancedMesh
  speed: number
}

export class Clouds {
  readonly group = new Group()
  private layers: Layer[] = []
  private material: MeshLambertMaterial

  constructor(count: number) {
    this.group.name = 'clouds'
    const rand = mulberry32(1337)
    this.material = new MeshLambertMaterial({
      vertexColors: true,
      flatShading: true,
      emissive: new Color('#1b2140'),
      emissiveIntensity: 1
    })

    if (count <= 0) return

    // Sea of clouds under the island, the horizon band and a few high clouds
    const below = Math.round(count * 0.45)
    const horizon = Math.round(count * 0.35)
    const high = Math.max(0, count - below - horizon)

    this.addLayer(rand, below, { rMin: 13, rMax: 38, yMin: -15, yMax: -8, sMin: 2.2, sMax: 4.2 }, 0.012)
    this.addLayer(rand, horizon, { rMin: 48, rMax: 85, yMin: -9, yMax: 2, sMin: 4, sMax: 7 }, -0.006)
    this.addLayer(rand, high, { rMin: 40, rMax: 62, yMin: 12, yMax: 20, sMin: 2.2, sMax: 3.6 }, 0.009)
  }

  private addLayer(
    rand: () => number,
    count: number,
    o: { rMin: number; rMax: number; yMin: number; yMax: number; sMin: number; sMax: number },
    speed: number
  ) {
    if (count <= 0) return
    const geometry = buildCloudGeometry(rand, 3 + Math.floor(rand() * 2))
    const mesh = new InstancedMesh(geometry, this.material, count)
    const m = new Matrix4()
    const q = new Quaternion()
    const up = new Vector3(0, 1, 0)
    const p = new Vector3()
    const s = new Vector3()
    for (let i = 0; i < count; i++) {
      // Spread evenly around the circle with some jitter
      const angle = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.9
      const r = o.rMin + rand() * (o.rMax - o.rMin)
      p.set(Math.cos(angle) * r, o.yMin + rand() * (o.yMax - o.yMin), Math.sin(angle) * r)
      const scale = o.sMin + rand() * (o.sMax - o.sMin)
      s.set(scale * (1 + rand() * 0.5), scale * (0.75 + rand() * 0.3), scale)
      q.setFromAxisAngle(up, rand() * Math.PI * 2)
      m.compose(p, q, s)
      mesh.setMatrixAt(i, m)
    }
    mesh.instanceMatrix.needsUpdate = true
    mesh.computeBoundingSphere()
    mesh.castShadow = false
    mesh.receiveShadow = false
    this.group.add(mesh)
    this.layers.push({ mesh, speed })
  }

  private static _white = new Color(1, 1, 1)
  private static _storm = new Color('#8d929c')
  /** 0 = fluffy white, 1 = heavy grey rain clouds */
  setOvercast(amount: number) {
    this.material.color.copy(Clouds._white).lerp(Clouds._storm, Math.min(1, Math.max(0, amount)))
  }

  /** Night tint keeps clouds readable (soft blue) instead of pitch black */
  setAmbientTint(color: Color, strength: number) {
    this.material.emissive.copy(color)
    this.material.emissiveIntensity = strength
  }

  update(delta: number, elapsed: number) {
    for (const layer of this.layers) {
      layer.mesh.rotation.y += layer.speed * delta
    }
    this.group.position.y = Math.sin(elapsed * 0.15) * 0.25
  }
}
