import { Color } from 'three'

/**
 * Time-of-day color script. Every value the atmosphere needs (sky gradient,
 * light colors, fog, stars...) is keyed here so the whole look can be tuned
 * in one place. Times are in the DayNightCycle convention:
 * 0 = midnight, 0.25 = sunrise, 0.5 = noon, 0.75 = sunset.
 */
type Key = {
  t: number
  zenith: string
  horizon: string
  /** Color of the sky below the horizon (seen under the floating island) */
  bottom: string
  /** Color of the main directional light (sun by day, moon by night) */
  keyColor: string
  keyIntensity: number
  hemiSky: string
  hemiGround: string
  hemiIntensity: number
  /** 0..1 how visible the sun glow is around the sun disc */
  sunGlow: number
  stars: number
}

const KEYS: Key[] = [
  {
    t: 0.0,
    zenith: '#070b24',
    horizon: '#1e2a5a',
    bottom: '#0b1030',
    keyColor: '#8fa8ff',
    keyIntensity: 1.5,
    hemiSky: '#5068b8',
    hemiGround: '#2a2850',
    hemiIntensity: 1.45,
    sunGlow: 0,
    stars: 1
  },
  {
    t: 0.19,
    zenith: '#141a46',
    horizon: '#3e3a72',
    bottom: '#151538',
    keyColor: '#8fa0ff',
    keyIntensity: 0.6,
    hemiSky: '#5560a8',
    hemiGround: '#2e2648',
    hemiIntensity: 1.4,
    sunGlow: 0.2,
    stars: 0.7
  },
  {
    t: 0.245,
    zenith: '#33468c',
    horizon: '#f39a7a',
    bottom: '#4a3d6e',
    keyColor: '#ff9a6a',
    keyIntensity: 0.0,
    hemiSky: '#9a8ac0',
    hemiGround: '#4a3448',
    hemiIntensity: 1.8,
    sunGlow: 1,
    stars: 0.15
  },
  {
    t: 0.3,
    zenith: '#4f92de',
    horizon: '#ffd0a0',
    bottom: '#8aa6d0',
    keyColor: '#ffd2a0',
    keyIntensity: 2.0,
    hemiSky: '#b8d4f0',
    hemiGround: '#6a5040',
    hemiIntensity: 1.3,
    sunGlow: 0.8,
    stars: 0
  },
  {
    t: 0.4,
    zenith: '#3a8be0',
    horizon: '#9fd2f2',
    bottom: '#86b8e2',
    keyColor: '#fff1dc',
    keyIntensity: 2.6,
    hemiSky: '#cfe6ff',
    hemiGround: '#7a6650',
    hemiIntensity: 1.35,
    sunGlow: 0.5,
    stars: 0
  },
  {
    t: 0.6,
    zenith: '#3a8be0',
    horizon: '#a6d4f0',
    bottom: '#8bbbe2',
    keyColor: '#fff0d6',
    keyIntensity: 2.6,
    hemiSky: '#cfe6ff',
    hemiGround: '#7a6650',
    hemiIntensity: 1.35,
    sunGlow: 0.5,
    stars: 0
  },
  {
    t: 0.69,
    zenith: '#4f7fce',
    horizon: '#ffd6a0',
    bottom: '#9ba8cf',
    keyColor: '#ffc07a',
    keyIntensity: 2.1,
    hemiSky: '#e0c8b8',
    hemiGround: '#6a4838',
    hemiIntensity: 1.3,
    sunGlow: 0.9,
    stars: 0
  },
  {
    t: 0.75,
    zenith: '#2f3a80',
    horizon: '#ff9a6c',
    bottom: '#5a3f70',
    keyColor: '#ff8050',
    keyIntensity: 0.0,
    hemiSky: '#b08ac0',
    hemiGround: '#4a3040',
    hemiIntensity: 1.8,
    sunGlow: 1,
    stars: 0.15
  },
  {
    t: 0.81,
    zenith: '#171c4c',
    horizon: '#5a3f78',
    bottom: '#1b1840',
    keyColor: '#8f9cff',
    keyIntensity: 1.1,
    hemiSky: '#5a5aa8',
    hemiGround: '#2e2648',
    hemiIntensity: 1.5,
    sunGlow: 0.25,
    stars: 0.75
  }
]

export type AtmosphereState = {
  zenith: Color
  horizon: Color
  bottom: Color
  keyColor: Color
  keyIntensity: number
  hemiSky: Color
  hemiGround: Color
  hemiIntensity: number
  sunGlow: number
  stars: number
}

type ParsedKey = Omit<Key, 'zenith' | 'horizon' | 'bottom' | 'keyColor' | 'hemiSky' | 'hemiGround'> & {
  zenith: Color
  horizon: Color
  bottom: Color
  keyColor: Color
  hemiSky: Color
  hemiGround: Color
}

const PARSED: ParsedKey[] = KEYS.map((k) => ({
  ...k,
  zenith: new Color(k.zenith),
  horizon: new Color(k.horizon),
  bottom: new Color(k.bottom),
  keyColor: new Color(k.keyColor),
  hemiSky: new Color(k.hemiSky),
  hemiGround: new Color(k.hemiGround)
}))

const smooth = (x: number) => x * x * (3 - 2 * x)

export const createAtmosphereState = (): AtmosphereState => ({
  zenith: new Color(),
  horizon: new Color(),
  bottom: new Color(),
  keyColor: new Color(),
  keyIntensity: 0,
  hemiSky: new Color(),
  hemiGround: new Color(),
  hemiIntensity: 0,
  sunGlow: 0,
  stars: 0
})

/** Writes the interpolated palette for `time` (0..1) into `out` without allocating */
export const sampleAtmosphere = (time: number, out: AtmosphereState) => {
  const t = ((time % 1) + 1) % 1
  let i = PARSED.length - 1
  for (let k = 0; k < PARSED.length; k++) {
    if (PARSED[k].t <= t) i = k
  }
  const a = PARSED[i]
  const b = PARSED[(i + 1) % PARSED.length]
  const span = (b.t - a.t + 1) % 1 || 1
  const f = smooth(((t - a.t + 1) % 1) / span)

  out.zenith.copy(a.zenith).lerp(b.zenith, f)
  out.horizon.copy(a.horizon).lerp(b.horizon, f)
  out.bottom.copy(a.bottom).lerp(b.bottom, f)
  out.keyColor.copy(a.keyColor).lerp(b.keyColor, f)
  out.hemiSky.copy(a.hemiSky).lerp(b.hemiSky, f)
  out.hemiGround.copy(a.hemiGround).lerp(b.hemiGround, f)
  out.keyIntensity = a.keyIntensity + (b.keyIntensity - a.keyIntensity) * f
  out.hemiIntensity = a.hemiIntensity + (b.hemiIntensity - a.hemiIntensity) * f
  out.sunGlow = a.sunGlow + (b.sunGlow - a.sunGlow) * f
  out.stars = a.stars + (b.stars - a.stars) * f
  return out
}
