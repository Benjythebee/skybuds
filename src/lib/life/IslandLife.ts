import { Box3, Mesh, Vector3 } from 'three'
import { CharacterState, Walker } from '../Walker'
import type { World } from '../World'
import type { Weather } from '../atmosphere/Weather'
import { Confetti } from '../atmosphere/Confetti'
import { PartyHat } from '../wearables/PartyHat'
import { isViewMode } from '../utils/featureFlags'

/** A place one Skybud can occupy (a seat by the fire, a dry spot under a tree) */
type Spot = { position: Vector3; facing: Vector3; taken: Walker | null }

type Activity =
  | { kind: 'campfire'; spot: Spot }
  | { kind: 'shelter'; spot: Spot }
  | { kind: 'party-host' }
  | { kind: 'party-guest' }

type Party = {
  host: Walker
  guests: Set<Walker>
  arrived: Set<Walker>
  phase: 'gather' | 'celebrate'
  timer: number
}

const TICK = 0.25
/** Body clearance kept around props when placing spots */
const CLEARANCE = 0.05

const pick = <T>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)]
const shuffle = <T>(list: T[]) => {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[list[i], list[j]] = [list[j], list[i]]
  }
  return list
}

const FIRESIDE_CHATTER = ['So cozy', 'Mmm, marshmallows', 'Nice fire!', 'Look at the stars', 'Tell me a story']
const RAIN_JOY = ['Splish splash!', 'I love rain!', 'Wheee!', 'Puddles!']
const SNOW_JOY = ['Snow!', 'Brrr!', 'Caught one!', '❄']
const STAR_WOW = ['Ooh!', 'Make a wish!', 'Did you see that?', 'Wow!']
const BIRTHDAY_WISHES = ['Happy birthday!', 'Hip hip hooray!', 'Happy mintday!', '🎉', 'Cake time!']

/**
 * The Skybuds' daily life: gathering at the campfire at night, running for
 * cover when it rains, looking up at shooting stars and the passing airship,
 * and throwing parties on mint anniversaries.
 *
 * Walkers only know how to walk to a point and hold a pose (Walker.goTo /
 * holdPose); this class decides who does what, a few times a second.
 */
export class IslandLife {
  readonly confetti = new Confetti()
  private activities = new Map<Walker, Activity>()
  private campfireSeats: Spot[] = []
  private shelterSpots: Spot[] = []
  private campfireCenter: Vector3 | null = null
  private spotsReady = false
  private timer = 0
  private night = false
  private raining = false
  private refillTimer = 0
  /** Walkers that couldn't reach a spot: they don't try again this night / shower */
  private gaveUp = new Set<Walker>()
  private rainLovers = new Set<Walker>()
  private airshipWavers = new Set<Walker>()
  private party: Party | null = null
  private partyCooldown = 12
  private birthdayCheck = 0
  /** Token ids (or walker ids for unminted ones) celebrating whatever the date */
  readonly forcedBirthdays = new Set<number>()

  constructor(
    private world: World,
    private weather: Weather
  ) {
    world.scene.add(this.confetti.points)
  }

  /** Seats around the fire and dry spots under trees, computed once the island is loaded */
  private setupSpots() {
    const world = this.world
    if (!world.island || !world.baseMesh) return
    const solids: Box3[] = []
    const vegetation: { mesh: Mesh; box: Box3; center: Vector3 }[] = []
    let fire: Box3 | null = null
    for (const mesh of world.meshesExcludingIsland) {
      const box = new Box3().setFromObject(mesh)
      if (/^M_(Tree|Bamboo|Umbrella)/.test(mesh.name)) {
        vegetation.push({ mesh, box, center: box.getCenter(new Vector3()) })
      } else {
        if (mesh.name.startsWith('M_Fire_Wood')) fire = box
        solids.push(box.clone().expandByScalar(CLEARANCE))
      }
    }
    const blocked = (p: Vector3, skip?: Mesh) => {
      if (solids.some((b) => p.x > b.min.x && p.x < b.max.x && p.z > b.min.z && p.z < b.max.z)) return true
      // Trunks (and the umbrella pole) are in the middle of their bounds
      return vegetation.some((v) => v.mesh !== skip && Math.hypot(p.x - v.center.x, p.z - v.center.z) < 0.09)
    }
    const onGround = (p: Vector3) => {
      const y = world.getGroundHeight(p.x, p.z)
      if (y === null) return false
      p.y = y
      return true
    }
    const spaced = (spots: Spot[], p: Vector3, gap: number) =>
      spots.every((s) => Math.hypot(s.position.x - p.x, s.position.z - p.z) >= gap)

    if (fire) {
      const center = fire.getCenter(new Vector3())
      this.campfireCenter = center
      // Two rows around the fire, wherever the rocks and the bench leave room
      for (const radius of [0.34, 0.52]) {
        for (let i = 0; i < 20; i++) {
          const a = (i / 20) * Math.PI * 2 + radius * 3
          const p = new Vector3(center.x + Math.cos(a) * radius, 0, center.z + Math.sin(a) * radius)
          if (!onGround(p) || blocked(p) || !spaced(this.campfireSeats, p, 0.16)) continue
          this.campfireSeats.push({ position: p, facing: center, taken: null })
        }
      }
    }

    for (const v of vegetation) {
      const half = Math.max(v.box.max.x - v.box.min.x, v.box.max.z - v.box.min.z) / 2
      const radius = Math.max(0.11, half * 0.62)
      const start = Math.random() * Math.PI * 2
      for (let i = 0; i < 6; i++) {
        const a = start + (i / 6) * Math.PI * 2
        const p = new Vector3(v.center.x + Math.cos(a) * radius, 0, v.center.z + Math.sin(a) * radius)
        if (!onGround(p) || blocked(p, v.mesh) || !spaced(this.shelterSpots, p, 0.14)) continue
        // Look out at the rain, away from the trunk
        const facing = p.clone().multiplyScalar(2).sub(v.center)
        this.shelterSpots.push({ position: p, facing, taken: null })
      }
    }
    this.spotsReady = true
  }

  /** Walkers that routines may use (not being edited, not posing for a screenshot) */
  private eligible(walker: Walker) {
    if (!walker.object || walker.paused) return false
    // In the normal UI a focused Skybud is being looked at (or designed): leave it alone
    if (!isViewMode && Walker.focusedWalker === walker) return false
    return true
  }

  private isFree(walker: Walker) {
    return !this.activities.has(walker) && this.eligible(walker)
  }

  private endActivity(walker: Walker) {
    const activity = this.activities.get(walker)
    if (!activity) return
    this.activities.delete(walker)
    if (activity.kind === 'campfire' || activity.kind === 'shelter') activity.spot.taken = null
    if (!walker.object) return
    walker.cancelGoal()
    walker.releasePose()
    walker.handheldLantern.hidden = false
    walker.speedFactor = this.ambientSpeed()
  }

  /** Walking speed multiplier for the current weather */
  private ambientSpeed() {
    return 1 - this.weather.snowAmount * 0.25 - this.weather.fogAmount * 0.15
  }

  private sendTo(walker: Walker, activity: Activity & { spot: Spot }, pose: CharacterState, onArrive?: () => void) {
    activity.spot.taken = walker
    this.activities.set(walker, activity)
    walker.goTo(activity.spot.position, {
      radius: 0.05,
      onDone: (arrived) => {
        if (this.activities.get(walker) !== activity) return
        if (!arrived) {
          this.gaveUp.add(walker)
          this.endActivity(walker)
          return
        }
        walker.speedFactor = 1
        walker.holdPose(pose, activity.spot.facing)
        onArrive?.()
      }
    })
  }

  private nearestFreeSpot(spots: Spot[], from: Vector3) {
    let best: Spot | null = null
    let bestDistance = Infinity
    for (const spot of spots) {
      if (spot.taken) continue
      const d = spot.position.distanceToSquared(from)
      if (d < bestDistance) {
        bestDistance = d
        best = spot
      }
    }
    return best
  }

  update(delta: number, viewportHeight: number, pixelRatio: number) {
    this.confetti.update(delta, viewportHeight, pixelRatio)
    this.timer += delta
    if (this.timer < TICK) return
    const dt = this.timer
    this.timer = 0

    if (!this.spotsReady) this.setupSpots()
    if (!this.spotsReady) return

    // Forget walkers that left the island, release those that became busy
    for (const walker of [...this.activities.keys()]) {
      if (!walker.object || !Walker.walkers.includes(walker)) {
        const activity = this.activities.get(walker)!
        if ('spot' in activity) activity.spot.taken = null
        this.activities.delete(walker)
      } else if (!this.eligible(walker)) {
        this.endActivity(walker)
      }
    }

    this.updateWeatherMood()
    this.updateRain(dt)
    this.updateCampfire(dt)
    this.updateBirthdays(dt)
  }

  /** Snow and fog slow everyone down a little */
  private updateWeatherMood() {
    const speed = this.ambientSpeed()
    for (const walker of Walker.walkers) {
      if (!this.activities.has(walker)) walker.speedFactor = speed
    }
    // Catching snowflakes
    if (this.weather.snowAmount > 0.5 && Math.random() < 0.12) {
      const walker = pick(Walker.walkers)
      if (walker && this.isFree(walker) && walker.isAvailable) {
        const p = walker.object.position
        if (walker.waveAt(new Vector3(p.x + Math.random() - 0.5, p.y, p.z + Math.random() - 0.5)) && Math.random() < 0.4) {
          walker.say(pick(SNOW_JOY))
        }
      }
    }
  }

  private updateRain(dt: number) {
    const amount = this.weather.rainAmount
    const wasRaining = this.raining
    this.raining = this.raining ? amount > 0.1 : amount > 0.35

    if (this.raining && !wasRaining) {
      this.gaveUp.clear()
      this.rainLovers.clear()
      this.endParty()
      for (const walker of Walker.walkers) {
        if (Math.random() < 0.25) this.rainLovers.add(walker)
      }
      // Everyone leaves the fire
      for (const [walker, activity] of this.activities) {
        if (activity.kind === 'campfire') this.endActivity(walker)
      }
    }
    if (!this.raining && wasRaining) {
      for (const [walker, activity] of [...this.activities]) {
        if (activity.kind === 'shelter') this.endActivity(walker)
      }
      this.rainLovers.clear()
      return
    }
    if (!this.raining) return

    // Run for cover (a few walkers per tick, so it isn't one synchronized stampede)
    let sent = 0
    for (const walker of shuffle([...Walker.walkers])) {
      if (sent >= 4) break
      if (!this.isFree(walker) || this.rainLovers.has(walker) || this.gaveUp.has(walker)) continue
      const spot = this.nearestFreeSpot(this.shelterSpots, walker.object.position)
      if (!spot) {
        // Nowhere dry left: enjoy it
        this.rainLovers.add(walker)
        continue
      }
      sent++
      this.sendTo(walker, { kind: 'shelter', spot }, CharacterState.IDLE)
      walker.speedFactor = 1.7
    }

    // The ones who stay out dance in the rain
    if (Math.random() < dt * 0.5) {
      const walker = pick([...this.rainLovers])
      if (walker && this.isFree(walker) && walker.isAvailable) {
        const p = walker.object.position
        walker.waveAt(new Vector3(p.x + Math.random() - 0.5, p.y, p.z + Math.random() - 0.5))
        if (Math.random() < 0.5) walker.say(pick(RAIN_JOY))
      }
    }
  }

  private updateCampfire(dt: number) {
    const cycle = this.world.dayNightCycle
    const wasNight = this.night
    // Head over at dusk, stay until dawn
    this.night = this.night ? cycle.nightFactor > 0.25 : cycle.nightFactor > 0.45
    const wanted = this.night && !this.raining

    const seated = [...this.activities].filter(([, a]) => a.kind === 'campfire')
    if (!wanted) {
      for (const [walker] of seated) this.endActivity(walker)
      return
    }
    if (!wasNight) {
      this.gaveUp.clear()
      this.refillTimer = 0
    }

    // The laziest Skybuds gather around the fire, the rest go on with their lanterns
    this.refillTimer -= dt
    if (this.refillTimer <= 0) {
      this.refillTimer = 6
      const goers = Math.ceil(Walker.walkers.length * 0.4)
      let missing = Math.min(goers - seated.length, this.campfireSeats.filter((s) => !s.taken).length)
      if (missing > 0) {
        // Lazy ones first, but not from the far end of the island (the night is short)
        const center = this.campfireCenter!
        const score = (w: Walker) => w.walkerInfo.laziness * 2 - w.object.position.distanceTo(center) / 5
        const candidates = Walker.walkers
          .filter((w) => this.isFree(w) && !this.gaveUp.has(w))
          .sort((a, b) => score(b) - score(a))
        for (const walker of candidates) {
          if (missing <= 0) break
          const spot = this.nearestFreeSpot(this.campfireSeats, walker.object.position)
          if (!spot) break
          missing--
          this.sendTo(walker, { kind: 'campfire', spot }, CharacterState.SITTING, () => {
            walker.handheldLantern.hidden = true
          })
          // Brisk walk toward the warmth
          walker.speedFactor = 1.35
        }
      }
    }

    // Fireside chatter
    if (Math.random() < dt * 0.12) {
      const sitting = seated.map(([w]) => w).filter((w) => w.heldPose === CharacterState.SITTING)
      const walker = pick(sitting)
      if (walker) walker.say(walker.walkerInfo.talkative ? pick(FIRESIDE_CHATTER) : 'zzz', 3)
    }
  }

  /** Mint anniversary (or forced for testing) */
  isBirthday(walker: Walker) {
    const info = walker.walkerInfo
    if (this.forcedBirthdays.has(info.tokenId || -walker.id - 1)) return true
    const minted = info.mintedAt
    if (!minted) return false
    const today = new Date()
    return (
      today.getFullYear() > minted.getFullYear() &&
      today.getMonth() === minted.getMonth() &&
      today.getDate() === minted.getDate()
    )
  }

  /** Makes a Skybud celebrate today, whatever its mint date (debug) */
  celebrate(walker: Walker) {
    this.forcedBirthdays.add(walker.walkerInfo.tokenId || -walker.id - 1)
    this.birthdayCheck = 0
    this.partyCooldown = 0
    this.endParty()
  }

  private updateBirthdays(dt: number) {
    this.birthdayCheck -= dt
    if (this.birthdayCheck <= 0) {
      this.birthdayCheck = 30
      for (const walker of Walker.walkers) {
        const birthday = this.isBirthday(walker)
        if (birthday && !walker.partyHat) walker.partyHat = new PartyHat(walker)
        if (!birthday && walker.partyHat) {
          walker.partyHat.dispose()
          walker.partyHat = null
        }
      }
    }

    if (this.party) {
      this.updateParty(dt)
      return
    }
    this.partyCooldown -= dt
    if (this.partyCooldown > 0 || this.raining || this.night) return
    this.partyCooldown = 50 + Math.random() * 40

    const hosts = Walker.walkers.filter((w) => w.partyHat && this.isFree(w))
    const host = pick(hosts)
    if (host) this.startParty(host)
  }

  private startParty(host: Walker) {
    const center = host.object.position
    const guests = Walker.walkers
      .filter((w) => w !== host && this.isFree(w))
      .map((w) => ({ w, d: w.object.position.distanceTo(center) }))
      .filter(({ d }) => d < 6)
      .sort((a, b) => a.d - b.d)
      .slice(0, 6)
      .map(({ w }) => w)
    if (guests.length === 0) return

    const party: Party = { host, guests: new Set(), arrived: new Set(), phase: 'gather', timer: 25 }
    this.party = party
    this.activities.set(host, { kind: 'party-host' })
    host.holdPose(CharacterState.IDLE)

    // A ring around the host, on walkable ground
    const start = Math.random() * Math.PI * 2
    guests.forEach((guest, i) => {
      const a = start + (i / guests.length) * Math.PI * 2
      const spot = new Vector3(center.x + Math.cos(a) * 0.32, center.y, center.z + Math.sin(a) * 0.32)
      if (this.world.getGroundHeight(spot.x, spot.z) === null) return
      const activity: Activity = { kind: 'party-guest' }
      this.activities.set(guest, activity)
      party.guests.add(guest)
      guest.goTo(spot, {
        radius: 0.06,
        onDone: (arrived) => {
          if (this.activities.get(guest) !== activity) return
          if (!arrived) {
            party.guests.delete(guest)
            this.endActivity(guest)
            return
          }
          guest.holdPose(CharacterState.IDLE, host.object.position)
          party.arrived.add(guest)
        }
      })
    })
    host.say(`It's my birthday!`, 4)
  }

  private updateParty(dt: number) {
    const party = this.party!
    if (!this.activities.has(party.host) || this.raining) {
      this.endParty()
      return
    }
    party.timer -= dt
    if (party.phase === 'gather') {
      const everyone = party.guests.size > 0 && party.arrived.size >= party.guests.size
      if (!everyone && party.timer > 0) return
      if (party.arrived.size === 0) {
        this.endParty()
        return
      }
      party.phase = 'celebrate'
      party.timer = 9
      const head = party.host.object.position.clone()
      head.y += 0.35
      this.confetti.burst(head, 110)
      // The host waves, the guests cheer one after another
      this.activities.set(party.host, { kind: 'party-host' })
      party.host.releasePose()
      party.host.waveAt()
      let delay = 300
      for (const guest of party.arrived) {
        setTimeout(() => {
          if (this.party === party && guest.heldPose) {
            guest.holdPose(CharacterState.TALKING, party.host.object.position)
            guest.say(pick(BIRTHDAY_WISHES), 2.5)
          }
        }, delay)
        delay += 450 + Math.random() * 400
      }
      setTimeout(() => {
        if (this.party === party) this.confetti.burst(head, 70)
      }, 2500)
      return
    }
    if (party.timer <= 0) this.endParty()
  }

  private endParty() {
    const party = this.party
    if (!party) return
    this.party = null
    this.endActivity(party.host)
    for (const guest of party.guests) this.endActivity(guest)
  }

  /** A shooting star crossed the sky: some Skybuds look up and wave */
  onShootingStar(direction: Vector3) {
    let exclaimed = false
    for (const walker of Walker.walkers) {
      if (!this.isFree(walker) || !walker.isAvailable || Math.random() > 0.5) continue
      setTimeout(() => {
        if (!walker.object) return
        const target = walker.object.position.clone().addScaledVector(direction, 10)
        if (walker.waveAt(target) && !exclaimed && Math.random() < 0.3) {
          exclaimed = true
          walker.say(pick(STAR_WOW), 2.5)
        }
      }, 150 + Math.random() * 900)
    }
  }

  onAirshipDeparture() {
    this.airshipWavers.clear()
  }

  /** Skybuds near the airship's path wave at it as it goes by */
  onAirshipNearby(position: Vector3) {
    for (const walker of Walker.walkers) {
      if (this.airshipWavers.has(walker) || !this.isFree(walker) || !walker.isAvailable) continue
      const p = walker.object.position
      if (Math.hypot(p.x - position.x, p.z - position.z) > 8) continue
      this.airshipWavers.add(walker)
      if (Math.random() > 0.6) continue
      walker.waveAt(position)
      if (Math.random() < 0.15) walker.say('Hello up there!', 2.5)
    }
  }
}
