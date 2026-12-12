import { Walker } from "../lib/Walker";
import { ITEMS_LIST } from "../lib/wearables/items";
import { Wearable } from "../lib/wearables/Wearable";
import React from "react";
import { useSceneContext } from "../store/SceneContext";
import { useSkybuds } from "../hooks/useSkybuds"
import { getAttribute } from "../web3/utils";
import { focusTokenId } from "../lib/utils/featureFlags";


export const LoadedSkyBuds = () => {

    const {world} = useSceneContext();

    const {data,isLoading} = useSkybuds('base');
    // ?focus=<tokenId> is honoured once, the first time that Skybud is on the island
    const focusDone = React.useRef(false)

    React.useEffect(() => {
        if(!world || !data.length) return
        let cancelled = false
        // The NFT list can arrive before Character.glb has loaded (cached
        // data, slow network): wait for the model before spawning walkers.
        Walker.ready.then(() => {
            if(cancelled) return
            data.forEach((skyBud) => {
                if(Walker.walkers.find((w)=>w.walkerInfo.tokenId == parseInt(skyBud.tokenId))){
                    // already loaded that tokenid
                    return
                }
                const speed = (getAttribute<number>(skyBud,'Speed') ||20) / 100
                const laziness = (getAttribute<number>(skyBud,'Laziness') || 20) / 100
                const talkative = getAttribute<boolean>(skyBud,'Talkative') ?? false
                const color = getAttribute<string>(skyBud,'Color') || '#FF5500'
                const wearables = getAttribute<number[]>(skyBud,'Wearables') || []
                const mintedAt = skyBud.mintedAt ? new Date(skyBud.mintedAt) : null

                const walker = Walker.create(world,undefined,{
                    tokenId: parseInt(skyBud.tokenId),
                    name: skyBud.name,
                    // get_nfts leaves the image out; the overlay reads it from
                    // tokenURI on selection (see web3/skybudImage.ts).
                    image_url: skyBud.image,
                    chain: 'base',
                    creator: '0x0000',
                    description: skyBud.description,
                    talkative: talkative,
                    speed: speed,
                    laziness: laziness,
                    color: parseInt(color.replace('#','0x'),16),
                    mintedAt: mintedAt && !isNaN(mintedAt.getTime()) ? mintedAt : null,
                },false)

                if(!walker.hatWearables){
                    walker.hatWearables = {}
                }
                for(const wearableID of wearables){
                    const uint = wearableID as keyof typeof ITEMS_LIST
                    const wearable = ITEMS_LIST[uint]
                    walker.hatWearables[wearable.category]= new Wearable(world.scene,walker,uint)
                }

            })

            if (focusTokenId !== null && !focusDone.current) {
                const walker = Walker.walkers.find((w) => w.walkerInfo.tokenId === focusTokenId)
                if (walker) {
                    focusDone.current = true
                    Walker.focusWalker(walker)
                } else {
                    console.warn(`?focus=${focusTokenId}: no Skybud with that token id on the island`)
                }
            }
        })
        return () => {
            cancelled = true
        }
    },[world,data])

    return <div />
}
