// Shared wording for Skybud traits. Keep in step with how Walker / IslandLife use them.

export const TRAIT_TIPS = {
  talkative:
    'Talkative Skybuds chat with others around the campfire at night; quiet ones just doze off',
  speed: 'How fast this Skybud walks around the island',
  laziness: 'How often this Skybud stops to sit down and rest'
}

const pick = (value: number, words: [number, string][]) =>
  (words.find(([max]) => value <= max) ?? words[words.length - 1])[1]

export const speedWord = (v: number) =>
  pick(v, [
    [0.15, 'Dawdler'],
    [0.35, 'Stroller'],
    [0.6, 'Brisk'],
    [0.85, 'Speedy'],
    [1, 'Zippy']
  ])

export const lazinessWord = (v: number) =>
  pick(v, [
    [0.2, 'Busy bee'],
    [0.45, 'Easygoing'],
    [0.7, 'Laid-back'],
    [1, 'Couch potato']
  ])

export const COLOR_PRESETS = [
  '#f87171',
  '#fb923c',
  '#facc15',
  '#4ade80',
  '#2dd4bf',
  '#60a5fa',
  '#a78bfa',
  '#f472b6',
  '#f5f5f4',
  '#57534e'
]
