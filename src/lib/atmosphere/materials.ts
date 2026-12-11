import { BufferAttribute, Color, Material, Mesh, MeshStandardMaterial } from 'three'

/**
 * Small shader patches applied on top of three's built-in materials, so we
 * keep lighting/shadows/fog for free and only pay a few extra instructions.
 */

/** Shared uniforms, updated once per frame by the day/night cycle */
export const atmosphereUniforms = {
  uTime: { value: 0 },
  uRimColor: { value: new Color('#ffd9b0') },
  uRimStrength: { value: 0.35 },
  uWind: { value: 1 }
}

/**
 * Soft fresnel rim on characters: makes the little Skybuds read clearly
 * against the island and gives them a polished "toy" look. The rim color
 * follows the sky so they pick up sunset/moonlight tints.
 */
export const applyRimLight = (material: MeshStandardMaterial) => {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uRimColor = atmosphereUniforms.uRimColor
    shader.uniforms.uRimStrength = atmosphereUniforms.uRimStrength
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform vec3 uRimColor;\nuniform float uRimStrength;'
      )
      .replace(
        '#include <opaque_fragment>',
        `{
          float rim = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
          outgoingLight += uRimColor * pow(rim, 3.0) * uRimStrength;
        }
        #include <opaque_fragment>`
      )
  }
  material.customProgramCacheKey = () => 'skybuds-rim'
  material.needsUpdate = true
}

/**
 * Gentle wind sway for vegetation. Each vertex gets a weight baked from its
 * height inside the mesh (0 at the base, 1 at the top), so trunks stay planted
 * while canopies move.
 */
export const bakeSwayWeights = (mesh: Mesh) => {
  const geometry = mesh.geometry
  if (geometry.getAttribute('aSway')) return
  geometry.computeBoundingBox()
  const box = geometry.boundingBox!
  const height = Math.max(1e-4, box.max.y - box.min.y)
  const pos = geometry.getAttribute('position')
  const weights = new Float32Array(pos.count)
  for (let i = 0; i < pos.count; i++) {
    const h = (pos.getY(i) - box.min.y) / height
    // Amplitude in the mesh's own units, proportional to its size
    weights[i] = h * h * height * 0.035
  }
  geometry.setAttribute('aSway', new BufferAttribute(weights, 1))
}

const windMaterials = new WeakMap<Material, MeshStandardMaterial>()

export const getWindMaterial = (source: MeshStandardMaterial) => {
  const cached = windMaterials.get(source)
  if (cached) return cached
  const material = source.clone()
  material.name = source.name + ' (wind)'
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = atmosphereUniforms.uTime
    shader.uniforms.uWind = atmosphereUniforms.uWind
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aSway;\nuniform float uTime;\nuniform float uWind;'
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          vec3 anchor = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          float phase = anchor.x * 1.7 + anchor.z * 1.3;
          float gust = sin(uTime * 0.6 + phase * 0.3) * 0.5 + 0.5;
          float sway = sin(uTime * 1.9 + phase) * (0.6 + gust * 0.6);
          float flutter = sin(uTime * 5.3 + phase * 2.0 + position.y * 8.0) * 0.18;
          transformed.x += (sway + flutter) * aSway * uWind;
          transformed.z += cos(uTime * 1.5 + phase * 1.3) * 0.5 * aSway * uWind;
        }`
      )
  }
  material.customProgramCacheKey = () => 'skybuds-wind'
  windMaterials.set(source, material)
  return material
}
