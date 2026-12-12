import React from 'react'
import { Color, MeshStandardMaterial } from 'three'
import { useAccount } from 'wagmi'
import { useConnectModal } from '@rainbow-me/rainbowkit'
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  ExternalLink,
  Loader2,
  Palette,
  RefreshCw,
  Sparkles,
  X
} from 'lucide-react'
import { Walker } from '../../lib/Walker'
import { Wearable } from '../../lib/wearables/Wearable'
import { ITEMS_BY_CATEGORY, WearableWithIndex } from '../../lib/wearables/items'
import { takeSkybudPortrait } from '../../lib/skybudPortrait'
import { useSceneContext } from '../../store/SceneContext'
import { cn } from '../../lib/ui-helpers/cn'
import {
  explorerTxUrl,
  isMintBusy,
  MINT_CHAIN_ID,
  MINT_CHAIN_NAME,
  MINT_IS_MAINNET,
  openseaTokenUrl,
  useMintStore
} from '../../web3/mintSkybud'
import { COLOR_PRESETS, lazinessWord, speedWord, TRAIT_TIPS } from './traits'

type Step = 'look' | 'personality' | 'mint'
const STEPS: { key: Step; label: string }[] = [
  { key: 'look', label: 'Look' },
  { key: 'personality', label: 'Personality' },
  { key: 'mint', label: 'Mint' }
]

/**
 * Panel for designing a new (unminted) Skybud and minting it.
 * Left side on desktop, bottom sheet on mobile, so the Skybud stays in view.
 */
export const CreateStudio = ({ walker, onClose }: { walker: Walker; onClose: () => void }) => {
  const [step, setStep] = React.useState<Step>('look')
  // Portrait shown in the Mint step and sent on-chain. Cleared when the look changes.
  const [portrait, setPortrait] = React.useState<string | null>(null)
  const mint = useMintStore()
  const mintingThis = mint.walker === walker && mint.stage !== 'idle'
  const busy = mintingThis && isMintBusy(mint.stage)
  const locked = mintingThis && mint.stage !== 'error'

  // A new draft starts fresh
  React.useEffect(() => {
    setStep('look')
    setPortrait(null)
  }, [walker])

  if (mintingThis && mint.stage === 'success') {
    return (
      <Panel>
        <Reveal onDone={() => useMintStore.getState().reset()} />
      </Panel>
    )
  }

  const stepIndex = STEPS.findIndex((s) => s.key === step)

  return (
    <Panel>
      <header className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold leading-tight">New Skybud</h2>
          <p className="text-xs text-white/60">Draft · not on-chain until you mint it</p>
        </div>
        <button
          className="p-1 rounded-md hover:bg-white/10 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          title={busy ? 'Wait for the mint to finish' : 'Close and discard this draft'}
          disabled={busy}
          onClick={onClose}
        >
          <X className="w-5 h-5" />
        </button>
      </header>

      <nav className="grid grid-cols-3 gap-1 bg-black/30 rounded-lg p-1 text-sm">
        {STEPS.map((s, i) => (
          <button
            key={s.key}
            data-active={s.key === step}
            disabled={locked}
            onClick={() => setStep(s.key)}
            className="rounded-md py-1 cursor-pointer data-[active=true]:bg-white/90 data-[active=true]:text-black text-white/80 hover:bg-white/10 data-[active=true]:hover:bg-white/90 disabled:cursor-not-allowed"
          >
            <span className="opacity-60 mr-1">{i + 1}</span>
            {s.label}
          </button>
        ))}
      </nav>

      <div className="flex-1 min-h-0 overflow-y-auto pr-1 -mr-1">
        {step === 'look' && <LookStep walker={walker} onLookChanged={() => setPortrait(null)} />}
        {step === 'personality' && <PersonalityStep walker={walker} />}
        {step === 'mint' && (
          <MintStep walker={walker} portrait={portrait} setPortrait={setPortrait} />
        )}
      </div>

      {!locked && (
        <footer className="flex justify-between gap-2 pt-1">
          <button
            className="flex items-center gap-1 px-3 py-2 rounded-lg text-sm hover:bg-white/10 cursor-pointer disabled:invisible"
            disabled={stepIndex === 0}
            onClick={() => setStep(STEPS[stepIndex - 1].key)}
          >
            <ArrowLeft className="w-4 h-4" /> Back
          </button>
          {stepIndex < STEPS.length - 1 && (
            <button
              className="flex items-center gap-1 px-4 py-2 rounded-lg text-sm font-bold bg-white/90 text-black hover:bg-white cursor-pointer"
              onClick={() => setStep(STEPS[stepIndex + 1].key)}
            >
              Next <ArrowRight className="w-4 h-4" />
            </button>
          )}
        </footer>
      )}
    </Panel>
  )
}

const Panel = ({ children }: { children: React.ReactNode }) => (
  <div
    className={cn(
      'CreateStudio absolute z-[11] pointer-events-auto text-white',
      'bg-black/50 backdrop-blur-md rounded-xl shadow-lg p-4 flex flex-col gap-3',
      // Bottom sheet on mobile, left column on desktop
      'inset-x-2 bottom-2 max-h-[58vh]',
      'md:inset-x-auto md:left-4 md:top-4 md:bottom-auto md:w-[360px] md:max-h-[calc(100%-2rem)]'
    )}
  >
    {children}
  </div>
)

const SectionTitle = ({ children, title }: { children: React.ReactNode; title?: string }) => (
  <h3 className="text-xs uppercase tracking-wide text-white/60 mb-2" title={title}>
    {children}
  </h3>
)

/* ----------------------------------- Look ---------------------------------- */

const LookStep = ({ walker, onLookChanged }: { walker: Walker; onLookChanged: () => void }) => {
  const { world } = useSceneContext()
  const [color, setColor] = React.useState('#' + new Color(walker.walkerInfo.color).getHexString())
  const categories = Object.keys(ITEMS_BY_CATEGORY)
  const [category, setCategory] = React.useState(categories[0])
  // Wearables live on the walker; bump this to re-render after changing them
  const [, setVersion] = React.useState(0)
  const equipped = walker.hatWearables || {}

  const applyColor = (hex: string) => {
    setColor(hex)
    walker.walkerInfo.color = parseInt(hex.replace('#', ''), 16)
    ;(walker.mesh.material as MeshStandardMaterial).color.set(walker.walkerInfo.color)
    onLookChanged()
  }

  const toggleItem = (item: WearableWithIndex) => {
    if (!walker.hatWearables) walker.hatWearables = {}
    const current = walker.hatWearables[item.category]
    if (current) {
      Wearable.dispose(current)
      delete walker.hatWearables[item.category]
    }
    // Clicking the item it already wears takes it off
    if (current?.wearableData.index !== item.index) {
      walker.hatWearables[item.category] = new Wearable(world.scene, walker, item.index)
    }
    setVersion((v) => v + 1)
    onLookChanged()
  }

  return (
    <div className="flex flex-col gap-4">
      <section>
        <SectionTitle>Color</SectionTitle>
        <div className="flex flex-wrap gap-2 items-center">
          {COLOR_PRESETS.map((c) => (
            <button
              key={c}
              title={c}
              onClick={() => applyColor(c)}
              data-active={c.toLowerCase() === color.toLowerCase()}
              className="w-7 h-7 rounded-full cursor-pointer border-2 border-transparent data-[active=true]:border-white data-[active=true]:scale-110 transition-transform"
              style={{ backgroundColor: c }}
            />
          ))}
          <label
            title="Pick any color"
            className="relative w-7 h-7 rounded-full cursor-pointer flex items-center justify-center bg-[conic-gradient(red,yellow,lime,cyan,blue,magenta,red)]"
          >
            <Palette className="w-4 h-4 text-black/70" />
            <input
              type="color"
              value={color}
              onChange={(e) => applyColor(e.target.value)}
              className="absolute inset-0 opacity-0 cursor-pointer"
            />
          </label>
        </div>
      </section>

      <section>
        <SectionTitle>Wearables</SectionTitle>
        <div className="flex flex-wrap gap-1 mb-2">
          {categories.map((c) => (
            <button
              key={c}
              data-active={c === category}
              onClick={() => setCategory(c)}
              className="relative px-3 py-1 rounded-full text-sm cursor-pointer bg-white/10 hover:bg-white/20 data-[active=true]:bg-white/90 data-[active=true]:text-black"
            >
              {c}
              {equipped[c] && (
                <span
                  title="Wearing one"
                  className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-purple-400"
                />
              )}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-2">
          {ITEMS_BY_CATEGORY[category].map((item) => {
            const isOn = equipped[item.category]?.wearableData.index === item.index
            return (
              <button
                key={item.index}
                data-active={isOn}
                title={isOn ? `Take off ${item.name}` : `Wear ${item.name}`}
                onClick={() => toggleItem(item)}
                className="relative rounded-lg p-1 flex flex-col items-center cursor-pointer bg-white/5 hover:bg-white/15 border-2 border-transparent data-[active=true]:border-purple-400 data-[active=true]:bg-purple-400/20"
              >
                <img src={item.imageUrl} alt={item.name} className="w-full aspect-square object-cover rounded-md" />
                <span className="text-xs mt-1 truncate w-full text-center">{item.name}</span>
                {isOn && <Check className="absolute top-1 right-1 w-4 h-4 text-purple-300" />}
              </button>
            )
          })}
        </div>
        <p className="text-xs text-white/50 mt-2">One item per category. Click a worn item to take it off.</p>
      </section>
    </div>
  )
}

/* ------------------------------- Personality ------------------------------- */

const TraitSlider = ({
  label,
  tip,
  value,
  word,
  left,
  right,
  onChange
}: {
  label: string
  tip: string
  value: number
  word: string
  left: string
  right: string
  onChange: (v: number) => void
}) => (
  <section title={tip}>
    <div className="flex justify-between items-baseline mb-1">
      <SectionTitle>{label}</SectionTitle>
      <span className="text-sm font-semibold">{word}</span>
    </div>
    <input
      type="range"
      min={0.01}
      max={1}
      step={0.01}
      value={value}
      aria-label={label}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="w-full accent-purple-400 cursor-pointer"
    />
    <div className="flex justify-between text-xs text-white/50">
      <span>{left}</span>
      <span>{right}</span>
    </div>
  </section>
)

const PersonalityStep = ({ walker }: { walker: Walker }) => {
  const info = walker.walkerInfo
  const [speed, setSpeed] = React.useState(info.speed)
  const [laziness, setLaziness] = React.useState(info.laziness)
  const [talkative, setTalkative] = React.useState(info.talkative)

  return (
    <div className="flex flex-col gap-5">
      <TraitSlider
        label="Speed"
        tip={TRAIT_TIPS.speed}
        value={speed}
        word={speedWord(speed)}
        left="Dawdler"
        right="Zippy"
        onChange={(v) => {
          setSpeed(v)
          walker.updateSpeed(v)
        }}
      />
      <TraitSlider
        label="Laziness"
        tip={TRAIT_TIPS.laziness}
        value={laziness}
        word={lazinessWord(laziness)}
        left="Busy bee"
        right="Couch potato"
        onChange={(v) => {
          setLaziness(v)
          info.laziness = v
        }}
      />
      <section title={TRAIT_TIPS.talkative}>
        <SectionTitle>Chattiness</SectionTitle>
        <div className="grid grid-cols-2 gap-1 bg-black/30 rounded-lg p-1 text-sm">
          {[
            { value: true, label: 'Chatty' },
            { value: false, label: 'Quiet' }
          ].map((o) => (
            <button
              key={o.label}
              data-active={talkative === o.value}
              onClick={() => {
                setTalkative(o.value)
                info.talkative = o.value
              }}
              className="rounded-md py-1.5 cursor-pointer hover:bg-white/10 data-[active=true]:bg-white/90 data-[active=true]:text-black"
            >
              {o.label}
            </button>
          ))}
        </div>
      </section>
      <p className="text-xs text-white/50">
        Speed changes show up right away: watch your Skybud on the island.
      </p>
    </div>
  )
}

/* ---------------------------------- Mint ----------------------------------- */

const MintStep = ({
  walker,
  portrait,
  setPortrait
}: {
  walker: Walker
  portrait: string | null
  setPortrait: (p: string | null) => void
}) => {
  const { world, screenshotManager } = useSceneContext()
  const { address, chainId } = useAccount()
  const { openConnectModal } = useConnectModal()
  const mint = useMintStore()
  const mintingThis = mint.walker === walker && mint.stage !== 'idle'
  const [capturing, setCapturing] = React.useState(false)

  const capture = React.useCallback(async () => {
    setCapturing(true)
    const shot = await takeSkybudPortrait(world, screenshotManager, walker)
    setCapturing(false)
    if (shot) setPortrait(shot)
    return shot
  }, [world, screenshotManager, walker])

  // Take the portrait on arrival so visitors see exactly what will be minted
  React.useEffect(() => {
    if (!portrait && !capturing && !mintingThis) capture()
  }, [])

  const onMint = async () => {
    const shot = portrait || (await capture())
    if (shot) useMintStore.getState().mint(walker, shot)
  }

  const info = walker.walkerInfo
  const wearables = Object.values(walker.hatWearables || {})
  const shownPortrait = portrait || mint.portrait

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-3">
        <div className="relative w-28 h-28 shrink-0 rounded-lg bg-white/10 overflow-hidden flex items-center justify-center">
          {shownPortrait && (
            <img src={'data:image/jpg;base64,' + shownPortrait} alt="Portrait" className="w-full h-full object-cover" />
          )}
          {capturing && <Loader2 className="absolute w-6 h-6 animate-spin" />}
          {!mintingThis && !capturing && (
            <button
              title={shownPortrait ? 'Take the portrait again' : 'Take a portrait'}
              onClick={capture}
              className="absolute bottom-1 right-1 p-1 rounded-md bg-black/60 hover:bg-black/80 cursor-pointer"
            >
              {shownPortrait ? <RefreshCw className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
            </button>
          )}
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm content-start">
          <dt className="text-white/60">Color</dt>
          <dd>
            <span
              className="inline-block w-3 h-3 rounded-full align-middle"
              style={{ backgroundColor: '#' + new Color(info.color).getHexString() }}
            />
          </dd>
          <dt className="text-white/60" title={TRAIT_TIPS.speed}>Speed</dt>
          <dd>{speedWord(info.speed)}</dd>
          <dt className="text-white/60" title={TRAIT_TIPS.laziness}>Laziness</dt>
          <dd>{lazinessWord(info.laziness)}</dd>
          <dt className="text-white/60" title={TRAIT_TIPS.talkative}>Chatty</dt>
          <dd>{info.talkative ? 'Yes' : 'No'}</dd>
          <dt className="text-white/60">Wearing</dt>
          <dd className="flex gap-1 flex-wrap">
            {wearables.length === 0 && <span className="text-white/50">Nothing</span>}
            {wearables.map((w) => (
              <img
                key={w.wearableData.index}
                src={w.wearableData.imageUrl}
                title={w.wearableData.name}
                alt={w.wearableData.name}
                className="w-6 h-6 rounded bg-white/10"
              />
            ))}
          </dd>
        </dl>
      </div>

      {mintingThis ? (
        <MintProgress onRetry={onMint} />
      ) : (
        <>
          <p className="text-xs text-white/70 bg-white/5 rounded-lg p-2">
            Minting stores this Skybud on {MINT_CHAIN_NAME}
            {MINT_IS_MAINNET ? '' : ' (testnet)'} for good: its look, personality and portrait
            can't be changed afterwards. The mint is free; you only pay the network fee shown in
            your wallet.
          </p>
          {address ? (
            <button
              disabled={capturing}
              onClick={onMint}
              title={`Mint this Skybud as an NFT on ${MINT_CHAIN_NAME}`}
              className="flex items-center justify-center gap-2 rounded-lg py-3 font-bold text-black bg-purple-400 hover:bg-purple-300 cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-5 h-5" />
              {chainId === MINT_CHAIN_ID ? 'Mint my Skybud' : `Switch to ${MINT_CHAIN_NAME} & mint`}
            </button>
          ) : (
            <button
              onClick={() => openConnectModal?.()}
              title="Connect a wallet to mint. You can keep designing without one"
              className="flex items-center justify-center gap-2 rounded-lg py-3 font-bold text-black bg-purple-400 hover:bg-purple-300 cursor-pointer"
            >
              Connect wallet to mint
            </button>
          )}
        </>
      )}
    </div>
  )
}

/** Step list shown while minting, or the error with a retry */
const MintProgress = ({ onRetry }: { onRetry: () => void }) => {
  const { stage, switched, hash, error } = useMintStore()

  if (stage === 'error') {
    return (
      <div className="flex flex-col gap-2">
        <div className="text-sm bg-red-500/20 border border-red-400/40 rounded-lg p-2">{error}</div>
        {hash && (
          <a className="text-xs underline text-white/70" href={explorerTxUrl(hash)} target="_blank" rel="noreferrer">
            See the transaction on Basescan
          </a>
        )}
        <button
          onClick={onRetry}
          className="flex items-center justify-center gap-2 rounded-lg py-2 font-bold text-black bg-purple-400 hover:bg-purple-300 cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" /> Try again
        </button>
      </div>
    )
  }

  const steps = [
    ...(switched ? [{ key: 'switching', label: `Switch to ${MINT_CHAIN_NAME}` }] : []),
    { key: 'confirm', label: 'Confirm in your wallet' },
    { key: 'pending', label: `Minting on ${MINT_CHAIN_NAME}` }
  ]
  const current = steps.findIndex((s) => s.key === stage)

  return (
    <ol className="flex flex-col gap-2 text-sm">
      {steps.map((s, i) => {
        const state = i < current ? 'done' : i === current ? 'active' : 'todo'
        return (
          <li key={s.key} className={cn('flex items-center gap-2', state === 'todo' && 'text-white/40')}>
            {state === 'done' && <Check className="w-4 h-4 text-green-400" />}
            {state === 'active' && <Loader2 className="w-4 h-4 animate-spin" />}
            {state === 'todo' && <span className="w-4 h-4 rounded-full border border-white/30" />}
            <span>{s.label}</span>
            {s.key === 'pending' && hash && (
              <a
                className="ml-auto text-xs underline text-white/70 flex items-center gap-1"
                href={explorerTxUrl(hash)}
                target="_blank"
                rel="noreferrer"
              >
                Basescan <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </li>
        )
      })}
      {stage === 'confirm' && (
        <li className="text-xs text-white/50">Check your wallet: it's waiting for you to approve the mint.</li>
      )}
    </ol>
  )
}

const Reveal = ({ onDone }: { onDone: () => void }) => {
  const { name, tokenId, hash, portrait } = useMintStore()
  return (
    <div className="flex flex-col items-center text-center gap-3 py-2 overflow-y-auto">
      <Sparkles className="w-6 h-6 text-purple-300" />
      {portrait && (
        <img
          src={'data:image/jpg;base64,' + portrait}
          alt={name || ''}
          className="w-36 h-36 rounded-xl object-cover shadow-lg"
        />
      )}
      <div>
        <h2 className="text-2xl font-bold">Meet {name}!</h2>
        <p className="text-sm text-white/70">Skybud #{tokenId} now lives on the island.</p>
      </div>
      <div className="flex gap-2 text-sm">
        {tokenId && (
          <a
            href={openseaTokenUrl(tokenId)}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 px-3 py-2 rounded-lg bg-[#2081E2] hover:bg-[#1868B7] font-bold"
          >
            <img src="/images/opensea_white.png" className="w-4 h-4" alt="" /> OpenSea
          </a>
        )}
        {hash && (
          <a
            href={explorerTxUrl(hash)}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/20"
          >
            Basescan <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </div>
      <button
        onClick={onDone}
        className="w-full rounded-lg py-2 font-bold text-black bg-white/90 hover:bg-white cursor-pointer"
      >
        Done
      </button>
    </div>
  )
}
