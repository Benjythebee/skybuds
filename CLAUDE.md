# CLAUDE.md

Skybuds is a small 3D floating-island world (Three.js + React) where visitors design a little character (color, speed, laziness, talkative, wearables) and mint it as an ERC-721 on **Base**. Every minted Skybud then lives on the island as a wandering NPC. Live at https://skybuds.benjylarcher.com.

The repo has three independent parts, each with its own toolchain:

| Part | Path | Stack |
|---|---|---|
| Web app | `/` (`src/`, `public/`, `index.html`) | Vite 6, React 18, TypeScript, Three.js r173, Tailwind 4, wagmi/viem + RainbowKit, react-query, zustand |
| Contracts | `contracts/` | Hardhat 2, Solidity 0.8.28 (`viaIR`, optimizer 100 runs), OpenZeppelin 5, ethers v6 + typechain |
| Read API | `serverless/` | Go functions on DigitalOcean Functions, calling the Alchemy NFT v3 API |

## Commands

Web app (root, pnpm 12 pinned via `packageManager`, Node 24 LTS — `.nvmrc`; 26 also supported):
```
pnpm install
pnpm dev        # vite dev server
pnpm build      # -> dist/
pnpm serve      # vite preview
pnpm run deploy # build and publish to Cloudflare by hand
```
There is no lint script and no real test suite for the web app (`pnpm test` runs vitest, which is not installed and has no tests).

Contracts (`cd contracts`, npm as bundled with Node — it has its own `package-lock.json` and `node_modules`):
```
npm test                 # hardhat test --network hardhat  (contracts/test/test.ts)
npm run compile
npm run deploy:sepolia   # defaultNetwork is "sepolia", which here means Base Sepolia (chainId 84532)
npm run deploy:mainnet   # Base mainnet (8453) — mainnet is already deployed, see note in the deploy script
npm run migrate-metadata:sepolia   # swap in a fresh SkyBudsMetadata and copy all tokens (scripts/migrate_metadata.ts)
npm run migrate-metadata:mainnet
```
`contracts/.env` (gitignored) holds `ALCHEMY_KEY` (RPC; without it the config falls back to Base's public RPC), `MNEMONIC` (deployer; may be left empty, then only read-only scripts work), `ETHERSCAN_API_KEY`, and `SKYBUDS_ADDRESS` for the migration (the MNEMONIC's first account must own SkyBuds). Never hardcode keys in `hardhat.config.ts`.
Because `defaultNetwork` is `sepolia`, any bare `npx hardhat ...` command talks to Base Sepolia. Always pass `--network hardhat` for local runs.

Serverless (`cd serverless`):
```
./deploy.sh   # doctl serverless connect skybuds && doctl serverless deploy . --env ./.env --build-env ./.env
```
Needs `serverless/.env` with `ALCHEMY_KEY`, `DEPLOYED_SKYBUDS_BASE`, `DEPLOYED_SKYBUDS_SEPOLIA`.
Go is built remotely (runtime `go:default`, currently go 1.25). On Windows, `doctl serverless upgrade` (required after updating doctl) creates symlinks, so it must run from an admin terminal or with Developer Mode on. `deploy.sh`'s `-v --verbose-build` flags aren't needed, and their verbose output may echo config. Connecting by DigitalOcean API is deprecated; future doctl versions will need `doctl serverless connect skybuds --access-key ...`.

Utility scripts (root):
- `scripts/take_screenshots.sh <dir> [overwrite]` — renders a 256×256 PNG thumbnail next to every `.glb` (used for wearable icons in `public/assets`).
- `npx tsx scripts/openAIVoice.ts sk-... [-o] [-c]` — generates TTS mp3s from root `voices.json` via OpenAI and copies the JSON to `src/data/voices.json`. The voice data is not currently wired into the app (only `src/voice.type.ts` references the shape).

The web app is a static-assets Cloudflare Worker (`cloudflare.config.ts`), deployed by `.github/workflows/deploy.yml` on every push to `master`. The workflow takes the `VITE_*` values from GitHub repository variables and needs the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets. The Read API is still on DigitalOcean Functions.

## Environment (root `.env`, Vite)

`VITE_PROJECT_ID` (WalletConnect/RainbowKit), `VITE_CURRENT_CHAIN_ID` (chain the mint targets; defaults to 84532), `VITE_DEPLOYED_SKYBUDS_SEPOLIA`, `VITE_DEPLOYED_METADATA_SEPOLIA`, `VITE_NAMESTORAGE_SEPOLIA`, `VITE_SKYBUDS_MAINNET`, `VITE_DEPLOYED_METADATA_MAINNET`, `VITE_NAMESTORAGE_MAINNET`. Never commit `.env` files.

Chain selection convention used throughout the frontend: `chainId != 84532` ⇒ mainnet (`VITE_SKYBUDS_MAINNET`, API `chain=base`), otherwise Base Sepolia (`VITE_DEPLOYED_SKYBUDS_SEPOLIA`, API `chain=testnet`).

## Architecture

### Data flow
1. **Create**: user picks traits/wearables in the overlay (`src/menu/overlay.tsx`). `ScreenshotManager` renders the character to a small JPEG and the **base64 string (no `data:` prefix) is stored fully on-chain**.
2. **Mint**: `SkyBuds.mint(wearables[], laziness 0-100, speed 0-100, isTalkative 0|1, colorHex, base64jpg)` via wagmi `writeContract`.
3. **Store**: `SkyBuds` forwards to `SkyBudsMetadata.setMetadata`, which packs traits into one `uint256` and stores it with the image.
4. **Read**: `tokenURI` returns `data:application/json;base64,...` built entirely on-chain (name from `NameStorage`, image as `data:image/jpg;base64,...`, attributes `Talkative|Speed|Laziness|Color|Wearables`).
5. **Populate the world**: `src/components/loadedSkybuds.tsx` → `useSkybuds('base')` → DO function `get_nfts` → Alchemy `getNFTsForContract` → array of raw metadata JSON → one `Walker` per token with its `Wearable`s.

### Contracts (`contracts/contracts/`)
- `SkyBuds.sol` — ERC721 "SkyBuds"/"SKB", `MAX_TOKENS = 1000`, token IDs start at 1. Owner-of-token can `updateWearables` / `updateMetadata`.
- `SkybudsMetadata.sol` — inherits `MetadataEncoding`. It is a **separately deployed contract** (SkyBuds stores its address and does not inherit it), owned by the `SkyBuds` contract after deploy. Every state-changing function must be `onlyOwner`, because anyone can call this contract directly; SkyBuds' `ownerOf` checks only protect calls routed through SkyBuds. It is replaceable: `SkyBuds.setMetadataContractAddress` + `scripts/migrate_metadata.ts` (copies every token, checks the packed value and the tokenURI match, then switches SkyBuds over).
- `MetadataEncoding.sol` — bit packing. Layout from bit 0: 10 wearable slots × 10 bits (ID 1–1000, 0 = empty), talkative 1 bit, speed 7 bits, laziness 7 bits, color 24 bits RGB.
- `NameStorage.sol` — 1000 pre-generated names (`contracts/data/names.json`, made by `scripts/name_generator.ts`), uploaded in chunks of 250 at deploy; `getNameForIndex(tokenId)` reads `names[tokenId-1]`.
- Deploy order (`scripts/SkyBuds_deploy.ts`): NameStorage → add names → SkyBudsMetadata(nameStorage) → SkyBuds(metadata) → metadata.transferOwnership(skyBuds).

**The bit layout is duplicated** in `MetadataEncoding.sol` and `src/web3/utils.ts` (`decodeMetadata`). Change both together. ABIs used by the frontend are copied by hand into `src/web3/SkyBudsABI.json` / `SkyBudsMetadataABI.json` — refresh them after changing contract interfaces.

### Serverless (`serverless/packages/skybuds/*/main.go`)
Each action takes `chain` = `testnet` | `base` and proxies Alchemy so the key stays server-side:
- `get_nfts` — all tokens' raw metadata minus `image`, plus `mintedAt` (ISO string or null; from `alchemy_getAssetTransfers` mints, since `getNFTsForContract`'s `mint` object is all nulls for SkyBuds). Used to populate the island.
- `get_owned_nfts?ownerWallet=` — tokens owned by a wallet (user tab, `useOwnedSkybuds`).
- `get_owner?tokenId=` — owner of a token (fallback in `useSkyBudOwner` when there is no injected wallet).
The function base URL (`https://faas-sfo3-....doserverless.co/.../skybuds/<action>`) is hardcoded in `src/hooks/useSkybuds.ts`, `useOwnedSkybuds.ts`, `useOwner.ts`.

### Web app (`src/`)
- `index.tsx` → `app.tsx`: `SceneProvider` (creates the Three scene once) + `Web3Provider` (wagmi/RainbowKit, chains `base` + `baseSepolia`) + react-query for the world loader.
- `store/SceneContext.tsx` — exposes `world`, `scene`, `camera`, `controls`, `screenshotManager`, `moveCamera` (GSAP camera tween). Access with `useSceneContext()`.
- `lib/cameraRig.ts` — `World.instance.cameraRig` eases the OrbitControls target and zoom every frame (`followTarget` for a Skybud, `moveTo` for a point); `Walker.focusWalker` / `unFocusWalker` and `World.moveCamera` go through it. Don't set `controls.target` or the camera position directly while it is moving.
- `lib/sceneInitiliazer.ts` (sic) — renderer, camera, OrbitControls, stats, render loop; renders into `<canvas id="canvas-render">`.
- `lib/World.ts` — singleton (`World.instance`); loads `/assets/island.glb`, owns day/night cycle, spatial sounds, fireflies, lighthouse, lanterns.
- `lib/Walker.ts` — the character. Heavy use of statics: `Walker.walkers` (all instances), shared GLTF loader, raycast picking, focus/unfocus, `Walker.updateWalkers(dt, frustum)`. State machine via `CharacterState` (Idle, Waving, Walking, Walkingwith, Sitting, Talking) with a state queue; behavior is driven by `speed`, `laziness`, `talkative`. `Walker.create(world, ..., meta, isNew)`.
- `lib/animations/proceduralClips.ts` — animation clips built in code: a `pose(t, phase)` function returning per-bone rotation offsets (degrees, bone-local axes, documented at the top of the file) over a base pose sampled from a `Character.glb` clip, baked into keyframe tracks at load. `AnimationManager.setGLTFAnimations` registers each one under the `CharacterState` with the same name (`SittingChair`, `Lounging`, `Fishing`, `FishingCast`, `FishingCatch`, `Binoculars`; `loop: false` clips play once and hold). `AnimationManager.rebuildProceduralClip(def)` swaps a rebuilt clip into every walker, for tuning from the console. `Walker.holdPose(state, facing, seat)` with a seat point puts the Skybud up on a bench/chair (`SEAT_HEIGHT`).
- `lib/wearables/items.ts` — `ITEMS_LIST`, keyed by **numeric wearable ID that is stored on-chain**. Each item: `category` (one per category per walker), `bone` to attach to, `url`/`imageUrl` under `/assets`, `scale`, `positionNudge`. `Wearable.ts` attaches it; `HandheldLantern.ts` is a special lit wearable.
- `lib/` misc: `dayNightCycle.ts`, `SpatialSounds.ts`, `SpeechBubble.ts`, `cameraFrameManager.ts`, `animationManager.ts`, `screenshotManager.ts`, `utils/` (fireflies shader, volumetric spotlight, `featureFlags.ts`).
- `menu/` — `RightMenu.tsx` (tabs: user, add, about), `overlay.tsx` (character editor + mint + view minted token), `WearableOverlay.tsx` (zustand store in `store/wearableOverlayStore.ts`).
- `lib/config.ts` — a global `lil-gui` instance, mounted into `#gui_container` (hidden by default, desktop only).
- `lib/quality.ts` — device tier (`low|medium|high`, auto-detected from GPU/mobile/memory, override with `?quality=`) and `AdaptiveResolution` (lowers/raises pixel ratio from frame time). The tier drives shadow map size/refresh rate, lamp lights, cloud/particle/star counts.
- `lib/atmosphere/` — the look: `palette.ts` (every time-of-day color/intensity in one keyframe table), `Sky.ts` (gradient dome, sun/moon halos, stars), `Clouds.ts` (instanced low-poly clouds), `Glow.ts` (additive halos, the cheap stand-in for bloom), `materials.ts` (shader patches: character rim light, vegetation wind sway). `dayNightCycle.ts` drives them. There is one shadow-casting light (sun by day, moon by night); its shadow frustum follows the camera (`setShadowFocus`).

- `lib/life/IslandLife.ts` — the Skybuds' routines, ticked ~4×/s from `World.update`: at night the laziest (and nearest) gather around the campfire, the first ones on the bench and stools (lanterns put away); by day a lazy one now and then rests by the fire, lounges on a swimming chair or two have a picnic, and a Skybud or two go fishing on the beach (spots found where the island texture turns water-blue; `FishingRod` in `lib/wearables/` draws the rod, line, bobber and fish in step with the fishing clips), now and then a lively one climbs the lighthouse (in at the door, out on the gallery to look out with `Binoculars`, back down and out; door, step and gallery are measured from the tower mesh with raycasts), in rain most run to dry spots under trees/bamboo/umbrella while a few dance in it, everyone waves at shooting stars and the passing airship, and on a mint anniversary (`walkerInfo.mintedAt`, from `get_nfts`) a Skybud wears a `PartyHat` and throws a party (guests gather, confetti). Seats/shelter spots are computed from the island meshes on load. It drives walkers only through `Walker.goTo` / `holdPose` / `releasePose` / `waveAt` / `say`, plus `walkStraight` (a straight line ignoring obstacles and the ground, for the lighthouse door and gallery), `conceal` (hidden with its wearables while inside) and `teleport`; clicking (focusing) a Skybud doesn't interrupt what it's doing; only a draft open in the creation studio (focused and not yet minted) is left alone. Off-screen walkers are frozen unless they have a `goal`.
- Seats are reserved (`Spot.taken`) when a Skybud is sent to one, and IslandLife also checks who is physically on a seat (`Walker.seatedAt`, held poses) before sending anyone or letting them settle, so two Skybuds never share one. A Skybud leaving a seat hops back down to where it climbed up from (`Walker.dismountTo`).
- `lib/object/IslandProps.ts` — props added in code at load (after `innerBoundingBox`, since placing them reads the ground height): two stools by the campfire, a copy of the swimming chair and umbrella on the west beach, a picnic blanket and basket. They join `meshesExcludingIsland`, so walkers avoid them and IslandLife finds them by name (`M_Stool*`, `M_Swimming*`, `M_Umbrella*`, `M_Picnic_Blanket`).
- `lib/atmosphere/Weather.ts` (clear / rain / snow / fog spells, GPU-animated rain and snow, synthesized rain sound), `ShootingStars.ts`, `Confetti.ts`; `lib/object/Airship.ts` (procedural blimp passing every few minutes). Weather feeds `dayNightCycle.weather` (grey palette, camera-relative fog, wind); `dayNightCycle.lampFactor` / `lampsOn` (night *or* gloomy weather) drive lamps, lanterns and the lighthouse. Debug controls: the "Island life" lil-gui folder.

URL flags (`lib/utils/featureFlags.ts`): `?view=true` hides all wallet/menus (display/embed mode); `?debug=true` enables debug; `?focus=<tokenId>` flies to that Skybud and follows it (opens its card unless in view mode); `?weather=clear|rain|snow|fog` pins the weather.

## Conventions
- Prettier: no semicolons, single quotes, no trailing commas (`.prettierrc`). Existing code is not consistently formatted — don't reformat unrelated lines.
- Imperative Three.js classes live in `src/lib`, React only wires them up. Prefer extending those classes over moving scene logic into components.
- Static assets go in `public/assets` (models + same-name `.png` thumbnail), `public/audio`, `public/images`. Source `.blend` files sit alongside but are gitignored and never deployed.
- Wearable IDs are permanent once minted on mainnet: never renumber or reuse an existing key in `ITEMS_LIST`; append new ones.

## Known issues / gotchas
- Metadata contract history: the original mainnet metadata contract (`0x25B9…7346`) had unprotected `updateWearables` / `updateBase64Uri` / `deleteTokenMetadata`. On 2026-12-12 it was replaced via `migrate-metadata:mainnet` with `0xF222…8CA1`, which is owned by SkyBuds and rejects direct calls (verified on-chain). The old contract is still open but nothing reads it any more. Nothing in `src/` or `serverless/` reads `VITE_DEPLOYED_METADATA_*`; the app reaches metadata through `SkyBuds.tokenURI`.
- `SkyBuds.updateBase64Uri` is `onlyOwner` *and* requires the caller to own the token, so in practice only the contract owner can use it on their own tokens.
- `get_nfts` follows Alchemy's `pageKey` (sent back as `startToken`) and skips, with a log line, tokens that have no usable metadata. It **drops `image`** from each token: the on-chain JPEG is ~20 KB of base64 and DO Functions cap a result at 1 MB, which would break at ~50 tokens (without images it's ~400 bytes/token). The overlay reads the image from `tokenURI` when a loaded Skybud is selected (`src/web3/skybudImage.ts`, keyed on `walkerInfo.chain`). Don't add large fields back to that response.
- `LoadedSkyBuds` always loads `'base'` (mainnet), even when the app is otherwise on Sepolia.
- An older Alchemy key is still in git history (it was hardcoded in `hardhat.config.ts` until 2026-12-12). Rotate or delete it in the Alchemy dashboard if that hasn't been done.
- `MetadataEncoding.sol` imports `hardhat/console.sol` and logs in `uintToHexString`.
- `scene.matrixWorldAutoUpdate` is **false**: the render loop calls `scene.updateMatrixWorld()` once, after walkers/mixers update and before wearables are attached to bones. Code that moves objects and renders outside the loop (e.g. `ScreenshotManager`) must update matrices itself. Island meshes are static (`matrixAutoUpdate = false`).
- Walker ground height comes from `World.getGroundHeight` (lazily cached raycasts on a 0.1 grid); obstacle/neighbour raycasts run ~15Hz per walker (`Walker.lookAhead`).
- `Walker.create` needs `Character.glb` loaded (`Walker.rootCharacter`). Anything that can run before the model is ready (API data, effects) must `await Walker.ready` first, as `LoadedSkyBuds` does.
- Readme TODOs: walking animation at night, unique names, mainnet deploy.
