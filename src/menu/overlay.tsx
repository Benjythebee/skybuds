import { Walker } from '../lib/Walker'
import { Plus, X } from 'lucide-react'
import React from 'react'
import { Color } from 'three'
import { useAccount } from 'wagmi'
import { useSceneContext } from '../store/SceneContext'
import { useSkyBudOwner } from '../hooks/useOwner'
import { fetchSkyBudImage } from '../web3/skybudImage'
import { isMintBusy, openseaTokenUrl, useMintStore } from '../web3/mintSkybud'
import { CreateStudio } from './studio/CreateStudio'
import { lazinessWord, speedWord, TRAIT_TIPS } from './studio/traits'

/**
 * Follows the selected Skybud: the creation studio for a draft (or one being minted),
 * a read-only card for a minted one, and a "New Skybud" button when nothing is selected.
 */
export const Overlay: React.FC = () => {
  const { world } = useSceneContext()
  const { address } = useAccount()
  const [walker, setWalker] = React.useState<Walker | null>(null)
  const mint = useMintStore()

  React.useEffect(() => {
    const onSelected = (w: Walker) => setWalker(w)
    const onUnselected = () => setWalker(null)
    Walker.events.on('walkerSelected', onSelected)
    Walker.events.on('walkerUnselected', onUnselected)
    return () => {
      Walker.events.off('walkerSelected', onSelected)
      Walker.events.off('walkerUnselected', onUnselected)
    }
  }, [])

  const createSkybud = async () => {
    await Walker.ready
    const w = Walker.create(world, undefined, { creator: address || 'Guest' })
    Walker.focusWalker(w)
  }

  const deselect = () => {
    const w = walker
    const mintingThis = !!w && mint.walker === w
    if (mintingThis && isMintBusy(mint.stage)) return
    if (mintingThis) mint.reset()
    Walker.unFocusWalker()
    // Closing a draft cancels it: take it off the island
    if (w && !w.isMinted) Walker.destroy(w)
    setWalker(null)
  }

  if (!walker) {
    return (
      <button
        onClick={createSkybud}
        title="Design your own Skybud and mint it onto the island"
        className="absolute top-6 right-20 z-10 h-10 px-3 rounded-lg flex items-center gap-1 font-bold text-black bg-purple-400 hover:bg-purple-300 shadow-lg cursor-pointer pointer-events-auto"
      >
        <Plus className="w-5 h-5" /> New Skybud
      </button>
    )
  }

  const inStudio = !walker.isMinted || (mint.walker === walker && mint.stage !== 'idle')
  if (inStudio) return <CreateStudio walker={walker} onClose={deselect} />

  return <SkybudCard key={walker.id} walker={walker} onClose={deselect} />
}

/** Read-only card for a minted Skybud */
const SkybudCard = ({ walker, onClose }: { walker: Walker; onClose: () => void }) => {
  const info = walker.walkerInfo
  const [imageUrl, setImageUrl] = React.useState(info.image_url || '')

  React.useEffect(() => {
    if (info.image_url || !info.chain) return
    let alive = true
    fetchSkyBudImage(info.chain, info.tokenId)
      .then((image) => {
        info.image_url = image
        if (alive) setImageUrl(image)
      })
      .catch((e) => console.error('Error fetching Skybud image:', e))
    return () => {
      alive = false
    }
  }, [walker])

  return (
    <div className="BottomOverlay absolute bottom-10 left-1/2 -translate-x-1/2 z-[11] pointer-events-auto">
      <div className="relative flex gap-3 bg-black/40 backdrop-blur-md p-4 rounded-xl text-white">
        <button
          className="absolute top-1 right-1 p-1 rounded-md hover:bg-white/10 cursor-pointer"
          title="Close"
          onClick={onClose}
        >
          <X className="w-5 h-5" />
        </button>
        <div
          className="w-20 h-20 lg:w-32 lg:h-32 rounded-lg overflow-hidden shrink-0"
          style={{ backgroundColor: '#' + new Color(info.color).getHexString() }}
          title={imageUrl ? undefined : 'Loading portrait…'}
        >
          {imageUrl && <img src={imageUrl} alt={info.name} className="w-full h-full object-cover" />}
        </div>
        <div className="flex flex-col justify-center items-start gap-1 pr-6">
          <h2 className="text-lg font-bold">{info.name}</h2>
          <Owner tokenId={info.tokenId} />
          <dl className="grid grid-cols-[auto_1fr] gap-y-0.5 gap-x-3 text-sm">
            <dt className="text-white/60 cursor-help" title={TRAIT_TIPS.talkative}>Chatty</dt>
            <dd>{info.talkative ? 'Yes' : 'No'}</dd>
            <dt className="text-white/60 cursor-help" title={TRAIT_TIPS.speed}>Speed</dt>
            <dd>{speedWord(info.speed)}</dd>
            <dt className="text-white/60 cursor-help" title={TRAIT_TIPS.laziness}>Laziness</dt>
            <dd>{lazinessWord(info.laziness)}</dd>
          </dl>
          <OpenseaButton tokenId={info.tokenId} chain={info.chain} />
        </div>
      </div>
    </div>
  )
}

const Owner = ({ tokenId }: { tokenId: number }) => {
  const { data: ownerAddress, isLoading } = useSkyBudOwner(tokenId, true)
  return (
    <div className="flex gap-1 text-sm">
      Owner:{' '}
      {isLoading ? (
        <div className="h-4 w-16 bg-gray-600/70 animate-pulse rounded" />
      ) : !ownerAddress ? (
        <span className="text-white/50">unknown</span>
      ) : (
        <a
          target="_blank"
          rel="noreferrer"
          className="cursor-pointer underline"
          title={`Current owner ${ownerAddress?.toString() ?? ''}. View on OpenSea`}
          href={`https://opensea.io/${ownerAddress?.toString()}`}
        >
          {ownerAddress?.toString().slice(0, 8) + '…'}
        </a>
      )}
    </div>
  )
}

const OpenseaButton = ({ tokenId, chain }: { tokenId: number; chain?: 'base' | 'testnet' }) => {
  const url = openseaTokenUrl(tokenId, chain)
  return (
    <a
      className="mt-1 flex gap-1 items-center text-sm font-bold bg-[#2081E2] hover:bg-[#1868B7] rounded-lg px-3 py-1.5"
      href={url}
      target="_blank"
      rel="noreferrer"
      title="View this Skybud on OpenSea"
    >
      <img src="/images/opensea_white.png" className="w-4 h-4" alt="" /> OpenSea
    </a>
  )
}
