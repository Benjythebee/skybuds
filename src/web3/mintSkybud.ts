import {
  getAccount,
  readContract,
  simulateContract,
  switchChain,
  waitForTransactionReceipt,
  writeContract
} from '@wagmi/core'
import {
  Abi,
  BaseError,
  InsufficientFundsError,
  parseEventLogs,
  UserRejectedRequestError,
  zeroAddress
} from 'viem'
import { Color } from 'three'
import { create } from 'zustand'
import { config } from '../lib/web3/provider'
import { Walker } from '../lib/Walker'
import SkybudsABI from './SkyBudsABI.json'
import { SkyBudMetadata } from './utils'

const abi = SkybudsABI.abi as Abi

/** The chain minting happens on (VITE_CURRENT_CHAIN_ID), whatever chain the wallet is on */
export const MINT_CHAIN_ID = parseInt(import.meta.env.VITE_CURRENT_CHAIN_ID || '84532')
export const MINT_IS_MAINNET = MINT_CHAIN_ID != 84532
export const MINT_CHAIN_NAME = MINT_IS_MAINNET ? 'Base' : 'Base Sepolia'
export const MINT_CONTRACT = ((MINT_IS_MAINNET
  ? import.meta.env.VITE_SKYBUDS_MAINNET
  : import.meta.env.VITE_DEPLOYED_SKYBUDS_SEPOLIA) || '0x') as `0x${string}`

export const explorerTxUrl = (hash: string) =>
  `https://${MINT_IS_MAINNET ? '' : 'sepolia.'}basescan.org/tx/${hash}`

/** `chain` defaults to the mint chain; Skybuds loaded on the island say which chain they came from */
export const openseaTokenUrl = (tokenId: number, chain?: 'base' | 'testnet') => {
  const mainnet = chain ? chain === 'base' : MINT_IS_MAINNET
  const contract = mainnet
    ? import.meta.env.VITE_SKYBUDS_MAINNET
    : import.meta.env.VITE_DEPLOYED_SKYBUDS_SEPOLIA
  return `https://${mainnet ? 'opensea.io' : 'testnets.opensea.io'}/assets/${
    mainnet ? 'base' : 'base_sepolia'
  }/${contract}/${tokenId}`
}

/**
 * idle → (switching) → confirm → pending → success
 * Any step can end in error; `retry` starts over from the top.
 */
export type MintStage = 'idle' | 'switching' | 'confirm' | 'pending' | 'success' | 'error'

type MintState = {
  stage: MintStage
  /** The draft Skybud being minted */
  walker: Walker | null
  /** Whether this attempt had to switch networks (to show that step) */
  switched: boolean
  hash: `0x${string}` | null
  tokenId: number | null
  name: string | null
  error: string | null
  /** The portrait sent on-chain, kept for retries and the reveal */
  portrait: string | null
  mint: (walker: Walker, portraitBase64: string) => Promise<void>
  reset: () => void
}

/** Turns wallet / RPC errors into a sentence a visitor can act on */
const describeError = (e: unknown): string => {
  if (e instanceof BaseError) {
    if (e.walk((err) => err instanceof UserRejectedRequestError))
      return 'You cancelled the request in your wallet.'
    if (e.walk((err) => err instanceof InsufficientFundsError))
      return `Not enough ETH on ${MINT_CHAIN_NAME} to pay the network fee.`
    if (e.shortMessage.includes('Max tokens minted'))
      return 'All 1000 Skybuds have been minted.'
    return e.shortMessage
  }
  return e instanceof Error ? e.message : 'Something went wrong.'
}

const traitsOf = (walker: Walker) => {
  const info = walker.walkerInfo
  const pct = (v: number) => Math.max(0, Math.min(100, Math.floor(v * 100)))
  return {
    wearables: walker.hatWearables
      ? Object.values(walker.hatWearables).map((w) => w.wearableData.index)
      : [],
    laziness: pct(info.laziness),
    speed: pct(info.speed),
    talkative: info.talkative ? 1 : 0,
    color: new Color(info.color).getHexString()
  }
}

/** tokenURI can lag a block behind the receipt on some RPCs: retry a few times */
const readMetadata = async (tokenId: number): Promise<SkyBudMetadata | null> => {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const uri = (await readContract(config, {
        address: MINT_CONTRACT,
        abi,
        functionName: 'tokenURI',
        args: [BigInt(tokenId)],
        chainId: MINT_CHAIN_ID as any
      })) as string
      return JSON.parse(atob(uri.split(',')[1])) as SkyBudMetadata
    } catch (e) {
      console.warn('tokenURI not readable yet:', e)
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
  return null
}

const initial = {
  stage: 'idle' as MintStage,
  walker: null,
  switched: false,
  hash: null,
  tokenId: null,
  name: null,
  error: null,
  portrait: null
}

/**
 * Minting lives outside React so it survives the panel re-rendering,
 * and the panel only has to show `stage`.
 */
export const useMintStore = create<MintState>((set, get) => ({
  ...initial,

  reset: () => set({ ...initial }),

  mint: async (walker, portrait) => {
    const busy = get().stage
    if (busy === 'switching' || busy === 'confirm' || busy === 'pending') return
    set({ ...initial, walker, portrait })

    try {
      const account = getAccount(config)
      if (!account.address) throw new Error('Connect a wallet first.')

      if (account.chainId !== MINT_CHAIN_ID) {
        set({ stage: 'switching', switched: true })
        await switchChain(config, { chainId: MINT_CHAIN_ID as any })
      }

      const t = traitsOf(walker)
      const args = [t.wearables, t.laziness, t.speed, t.talkative, t.color, portrait]

      // Simulate first so a revert (e.g. sold out) shows a clear message before the wallet opens
      set({ stage: 'confirm' })
      const { request } = await simulateContract(config, {
        address: MINT_CONTRACT,
        abi,
        functionName: 'mint',
        args,
        account: account.address,
        chainId: MINT_CHAIN_ID as any
      })
      const hash = await writeContract(config, request)

      set({ stage: 'pending', hash })
      const receipt = await waitForTransactionReceipt(config, {
        hash,
        chainId: MINT_CHAIN_ID as any
      })
      if (receipt.status !== 'success') throw new Error('The mint transaction failed on-chain.')

      const minted = parseEventLogs({ abi, logs: receipt.logs, eventName: 'Transfer' }).find(
        (log) =>
          log.address.toLowerCase() === MINT_CONTRACT.toLowerCase() &&
          (log.args as any).from === zeroAddress
      )
      const tokenId = minted ? Number((minted.args as any).tokenId) : 0
      if (!tokenId) throw new Error('Minted, but the token id could not be read from the receipt.')

      // The Skybud is real now: give the walker its on-chain identity
      const info = walker.walkerInfo
      info.tokenId = tokenId
      info.creator = account.address
      info.chain = MINT_IS_MAINNET ? 'base' : 'testnet'
      info.image_url = 'data:image/jpg;base64,' + portrait

      const meta = await readMetadata(tokenId)
      const name = meta?.name || `Skybud #${tokenId}`
      info.name = name
      if (meta?.image) info.image_url = meta.image

      set({ stage: 'success', tokenId, name })
    } catch (e) {
      console.error('Mint failed:', e)
      set({ stage: 'error', error: describeError(e) })
    }
  }
}))

export const isMintBusy = (stage: MintStage) =>
  stage === 'switching' || stage === 'confirm' || stage === 'pending'
