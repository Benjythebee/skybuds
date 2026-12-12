import { Vector3 } from 'three'
import { CharacterState, Walker } from './Walker'
import { World } from './World'
import { ScreenshotManager } from './screenshotManager'

/**
 * Renders the 512×512 portrait that gets stored on-chain: the Skybud mid-wave,
 * at midday, alone, in a fixed spot. Returns base64 JPEG without the `data:` prefix.
 */
export const takeSkybudPortrait = (
  world: World,
  screenshotManager: ScreenshotManager,
  walker: Walker
): Promise<string | null> =>
  new Promise((resolve) => {
    const portraitSpot = new Vector3(0, 1, 0).add(new Vector3(0, 0.1, 2))
    const prevPos = walker.object.position.clone()
    const prevDirection = walker.direction.clone()
    const dayTime = world.dayNightCycle.getTimeOfDay()

    walker.paused = true
    walker.object.position.copy(portraitSpot)
    Walker.animationManager.pauseAnimationAtFrame(walker, CharacterState.WAVING, 1.45)
    world.dayNightCycle.setTimeOfDay(0.52)

    // Let one frame apply the pose and lighting before rendering
    setTimeout(async () => {
      let url: string | null = null
      try {
        walker.forceUpdateWearables()
        Walker.hideAllWalkers([walker])
        url = (await screenshotManager.takeScreenshotOfCharacter(walker, 512, 512, true)) || null
      } catch (e) {
        console.error('Portrait failed:', e)
      } finally {
        Walker.showAllWalkers()
        Walker.animationManager.continueAnimation(walker)
        walker.object.position.copy(prevPos)
        walker.direction.copy(prevDirection)
        walker.paused = false
        world.dayNightCycle.setTimeOfDay(dayTime)
      }
      resolve(url)
    }, 5)
  })
