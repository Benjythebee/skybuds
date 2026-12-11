import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Camera,
  Color,
  Group,
  Mesh,
  MeshBasicMaterial,
  Points,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
  Vector3
} from 'three'
import type { AtmosphereState } from './palette'

const SKY_RADIUS = 400

/**
 * Gradient sky dome with a sun disc + halo, a moon halo, a faint milky way and
 * twinkling stars. Everything is drawn in two draw calls (dome + points) and
 * follows the camera so it always reads as "infinitely far".
 */
export class Sky {
  readonly group = new Group()
  private dome: Mesh<SphereGeometry, ShaderMaterial>
  private stars: Points<BufferGeometry, ShaderMaterial>
  private moon: Mesh<SphereGeometry, MeshBasicMaterial>

  constructor(starCount: number) {
    this.group.name = 'sky'
    this.group.renderOrder = -10

    const domeMaterial = new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      uniforms: {
        uZenith: { value: new Color() },
        uHorizon: { value: new Color() },
        uBottom: { value: new Color() },
        uSunDir: { value: new Vector3(0, 1, 0) },
        uSunColor: { value: new Color('#ffe2b0') },
        uSunGlow: { value: 0 },
        uMoonDir: { value: new Vector3(0, -1, 0) },
        uNight: { value: 0 }
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = vec4(p.xy, p.w * 0.99999, p.w); // always at the far plane
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uBottom;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunGlow;
        uniform vec3 uMoonDir;
        uniform float uNight;
        varying vec3 vDir;

        void main() {
          vec3 dir = normalize(vDir);
          float h = dir.y;

          // Soft gradient: horizon band -> zenith, and a deeper tone below
          vec3 col = mix(uHorizon, uZenith, pow(smoothstep(-0.04, 0.42, h), 0.75));
          col = mix(col, uBottom, smoothstep(0.0, -0.55, h));

          // Sun: wide warm halo, tight glow and a soft disc
          float sd = max(dot(dir, uSunDir), 0.0);
          float halo = pow(sd, 6.0) * 0.35 + pow(sd, 48.0) * 0.5;
          col += uSunColor * halo * uSunGlow;
          col = mix(col, vec3(1.0, 0.97, 0.88), smoothstep(0.9988, 0.9994, sd) * step(-0.05, uSunDir.y));

          // Moon halo (the moon itself is a textured mesh)
          float md = max(dot(dir, uMoonDir), 0.0);
          col += vec3(0.55, 0.65, 1.0) * (pow(md, 24.0) * 0.18 + pow(md, 300.0) * 0.25) * uNight;

          // Faint milky way band across the night sky
          float band = 1.0 - abs(dot(dir, normalize(vec3(0.45, 0.25, 0.86))));
          col += vec3(0.35, 0.33, 0.55) * pow(band, 9.0) * 0.12 * uNight * smoothstep(-0.05, 0.3, h);

          // Tiny dither so the gradient never bands on 8-bit displays
          float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
          col += (n - 0.5) / 255.0;

          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`
    })
    this.dome = new Mesh(new SphereGeometry(SKY_RADIUS, 32, 16), domeMaterial)
    this.dome.renderOrder = -10
    this.dome.frustumCulled = false
    this.dome.name = 'sky_dome'

    this.stars = this.createStars(starCount)
    this.moon = this.createMoon()

    this.group.add(this.dome, this.stars, this.moon)
  }

  private createStars(count: number) {
    const positions = new Float32Array(count * 3)
    const seeds = new Float32Array(count)
    const v = new Vector3()
    for (let i = 0; i < count; i++) {
      // Uniform on the upper hemisphere, slightly dipping under the horizon
      do {
        v.set(Math.random() * 2 - 1, Math.random() * 1.15 - 0.15, Math.random() * 2 - 1)
      } while (v.lengthSq() > 1 || v.lengthSq() < 0.01)
      v.normalize().multiplyScalar(SKY_RADIUS * 0.9)
      positions.set([v.x, v.y, v.z], i * 3)
      seeds[i] = Math.random()
    }
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(positions, 3))
    geometry.setAttribute('aSeed', new BufferAttribute(seeds, 1))

    const material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      // Drawn at the far plane: the depth test hides stars behind the island and clouds
      depthTest: true,
      blending: AdditiveBlending,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uPixelRatio: { value: 1 }
      },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        uniform float uTime;
        uniform float uPixelRatio;
        varying float vAlpha;
        void main() {
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = vec4(p.xy, p.w * 0.99999, p.w);
          float twinkle = 0.65 + 0.35 * sin(uTime * (1.0 + aSeed * 2.5) + aSeed * 40.0);
          float big = step(0.93, aSeed);
          gl_PointSize = (1.8 + big * 1.8 + aSeed) * uPixelRatio;
          // Fade toward the horizon
          float h = normalize(position).y;
          vAlpha = twinkle * smoothstep(-0.12, 0.08, h) * (0.6 + aSeed * 0.6);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d);
          gl_FragColor = vec4(vec3(1.0, 0.96, 0.88) * a * vAlpha * uOpacity, 1.0);
        }`
    })
    const points = new Points(geometry, material)
    points.frustumCulled = false
    points.renderOrder = -9
    points.name = 'sky_stars'
    return points
  }

  private createMoon() {
    const texture = new TextureLoader().load('/images/moon_1k.jpg')
    texture.colorSpace = SRGBColorSpace
    const material = new MeshBasicMaterial({
      map: texture,
      color: new Color('#fff6e0'),
      transparent: true,
      depthWrite: false,
      fog: false
    })
    const moon = new Mesh(new SphereGeometry(9, 24, 16), material)
    moon.renderOrder = -8
    moon.frustumCulled = false
    moon.name = 'sky_moon'
    return moon
  }

  update(
    camera: Camera,
    state: AtmosphereState,
    sunDir: Vector3,
    moonDir: Vector3,
    elapsed: number,
    pixelRatio: number
  ) {
    // Keep the sky centered on the viewer
    this.group.position.copy(camera.position)

    const u = this.dome.material.uniforms
    u.uZenith.value.copy(state.zenith)
    u.uHorizon.value.copy(state.horizon)
    u.uBottom.value.copy(state.bottom)
    u.uSunDir.value.copy(sunDir)
    u.uSunGlow.value = state.sunGlow
    u.uMoonDir.value.copy(moonDir)
    u.uNight.value = state.stars

    const s = this.stars.material.uniforms
    s.uTime.value = elapsed
    s.uOpacity.value = state.stars
    s.uPixelRatio.value = pixelRatio
    this.stars.visible = state.stars > 0.01
    this.stars.rotation.y = elapsed * 0.004

    const moonVisible = Math.min(1, Math.max(0, moonDir.y * 6 + 0.2))
    this.moon.visible = moonVisible > 0.01
    this.moon.material.opacity = moonVisible
    this.moon.position.copy(moonDir).multiplyScalar(SKY_RADIUS * 0.8)
    this.moon.lookAt(camera.position)
  }
}
