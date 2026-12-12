import { readContract } from '@wagmi/core'
import { base, baseSepolia } from 'wagmi/chains'
import { config } from '../lib/web3/provider'
import SkybudsABI from './SkyBudsABI.json'
import { SkyBudMetadata } from './utils'

export type SkyBudChain = 'base' | 'testnet'

const cache = new Map<string, Promise<string>>()

/**
 * The get_nfts list leaves out each token's image (it is the full on-chain
 * JPEG and would push the response past DigitalOcean's 1 MB limit), so read it
 * from tokenURI when it is needed. Results are cached per chain and token.
 */
export const fetchSkyBudImage = (chain: SkyBudChain, tokenId: number) => {
  const key = `${chain}:${tokenId}`
  let pending = cache.get(key)
  if (!pending) {
    const isMainnet = chain === 'base'
    pending = (
      readContract(config, {
        chainId: isMainnet ? base.id : baseSepolia.id,
        address: (isMainnet
          ? import.meta.env.VITE_SKYBUDS_MAINNET
          : import.meta.env.VITE_DEPLOYED_SKYBUDS_SEPOLIA) as `0x${string}`,
        abi: SkybudsABI.abi,
        functionName: 'tokenURI',
        args: [tokenId]
      }) as Promise<string>
    ).then((uri) => {
      const metadata = JSON.parse(atob(uri.split(',')[1])) as SkyBudMetadata
      return metadata.image || ''
    })
    // Don't cache a failure: let the next selection try again.
    pending.catch(() => cache.delete(key))
    cache.set(key, pending)
  }
  return pending
}
