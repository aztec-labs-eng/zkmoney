/** What the Long shot screens read off a game's state; every clock is an argument. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OperationRecord } from "@obsidion/front-core"
import {
  longShotPayout,
  longShotPotAfterSettle,
  longShotWins,
  maxMultiple,
  multipleOf,
  roundPublishedAt,
  stakeForMultiple,
  type LongShotConfig,
  type LongShotGame,
  type PendingLongShot,
} from "@obsidion/sdk"
import type { LongShotSnapshot } from "./longShotReads"

/** The contract's POT_TTL: a pot nobody bets on for this long goes to the treasury. */
export const POT_TTL_S = 172_800n

/** The shots offered with one tap. */
export const PRESETS = [2, 10, 100, 1000] as const

/** The shot a screen opens on, when its pot offers it. */
const DEFAULT_MULTIPLE = 100

/** A chance's precision, in parts of a percent. */
const PRECISION = 10n ** 12n

/** The slider's steps from 2x to the pot's longest shot. */
export const SLIDER_STEPS = 1000

/**
 * Whether this account's claim of a win in `fragment` still runs. Until it lands the chain shows the bet pending, and
 * a bet's batch would settle that same bet and race the claim for its nullifier.
 */
export function claimRunning(records: readonly OperationRecord[], fragment: string): boolean {
  return records.some(
    (r) => r.kind === "longshot-claim" && r.payload.game === fragment && r.endedAt === undefined,
  )
}

/** A bet this wallet placed, as this screen saw it. */
export interface PlacedShot {
  bet: bigint
  pot: bigint
  stake: bigint
  /** The bet still proves: the dial rests until its tx is sent, as the spin would fight the proof for the CPU. */
  proving?: boolean
  /** When its round is predicted out, ms, from the slot it was sent in: shown until its block is found. */
  predictedAt?: number
}

export interface ShotOutcome {
  won: boolean
  pot: bigint
  stake: bigint
  /** What the player got back, 0n on a loss. */
  payout: bigint
  /** Where the draw landed on the dial, from 0 to 1; unknown when the outcome was read off the game after its settle. */
  landed?: number
}

/** A pending bet whose round is out: how it landed, read before any settle. */
export interface RevealedShot {
  bet: bigint
  playerWon: boolean
  /** Where the draw landed on the dial, from 0 to 1: the bet wins below its chance. */
  landed: number
}

export type LongShotScene =
  | { kind: "open"; pot: bigint; endsAt: number }
  | { kind: "expired" }
  | { kind: "pending"; mine: boolean; landsAt: number | undefined }

/**
 * `$10`, `$9.51`, `$0.01001`: a game amount, to four significant figures and never fewer than cents, so a tiny
 * stake shows as small as it really is.
 */
export function longShotAmount(atomic: bigint): string {
  const unit = 10n ** BigInt(DEFAULT_DECIMALS)
  const whole = atomic / unit
  const digits = whole > 0n ? whole.toString().length : -leadingZeros(atomic % unit)
  const places = Math.min(DEFAULT_DECIMALS, Math.max(2, 4 - digits))
  const step = 10n ** BigInt(DEFAULT_DECIMALS - places)
  const rounded = (atomic + step / 2n) / step
  const scale = 10n ** BigInt(places)
  const fraction = (rounded % scale).toString().padStart(places, "0").replace(/0+$/, "")
  const shown = fraction.length === 0 ? "" : `.${fraction.padEnd(2, "0")}`
  return `$${(rounded / scale).toLocaleString("en-US")}${shown}`
}

/** The zeros after the point before a fraction's first digit. */
function leadingZeros(fraction: bigint): number {
  if (fraction === 0n) return 0
  return DEFAULT_DECIMALS - fraction.toString().length
}

/** `0.0999%`, `10%`: a chance as a percentage, to three significant figures. */
export function chancePercent(pot: bigint, stake: bigint): string {
  const chance = Number((stake * 100n * PRECISION) / (pot + stake)) / Number(PRECISION)
  return `${chance.toLocaleString("en-US", { maximumSignificantDigits: 3 })}%`
}

/** The protocol's cut of a win on `pot`. */
export function winFee(pot: bigint, config: Pick<LongShotConfig, "feeBps">): bigint {
  return (pot * config.feeBps) / 10_000n
}

/** What a shot of `multiple` on `pot` stakes, held between the game's minimum and the pot. */
export function shotStake(
  pot: bigint,
  multiple: number,
  config: Pick<LongShotConfig, "minStake">,
): bigint {
  return stakeForMultiple(pot, multiple, config.minStake)
}

/** The longest shot `pot` offers: the minimum stake against it. */
export function longestShot(pot: bigint, config: Pick<LongShotConfig, "minStake">): number {
  return maxMultiple(pot, config.minStake)
}

/** The smallest pot that offers a shot of `multiple`: (multiple - 1) minimum stakes. */
export function potUnlocking(multiple: number, config: Pick<LongShotConfig, "minStake">): bigint {
  return BigInt(multiple - 1) * config.minStake
}

/** The shot a screen opens on: 100x where the pot offers it, else the longest preset it does. */
export function defaultMultiple(pot: bigint, config: Pick<LongShotConfig, "minStake">): number {
  const longest = longestShot(pot, config)
  if (longest >= DEFAULT_MULTIPLE) return DEFAULT_MULTIPLE
  return [...PRESETS].reverse().find((m) => m <= longest) ?? 2
}

/** The multiple at `step` of the slider: a log scale from 2x to `longest`, whole from 10x up. */
export function sliderMultiple(step: number, longest: number): number {
  if (longest <= 2 || step <= 0) return 2
  if (step >= SLIDER_STEPS) return longest
  const m = 2 * Math.pow(longest / 2, step / SLIDER_STEPS)
  return Math.min(longest, m < 10 ? Math.round(m * 10) / 10 : Math.round(m))
}

/** The slider step that shows `multiple`. */
export function sliderStep(multiple: number, longest: number): number {
  if (longest <= 2) return 0
  const step = (SLIDER_STEPS * Math.log(multiple / 2)) / Math.log(longest / 2)
  return Math.min(SLIDER_STEPS, Math.max(0, Math.round(step)))
}

/** What a shot of `stake` on `pot` plays for: its multiple, its payout, and the fee a win pays. */
export function shotTerms(pot: bigint, stake: bigint, config: Pick<LongShotConfig, "feeBps">) {
  return {
    multiple: multipleOf(pot, stake),
    payout: longShotPayout(pot, stake, config.feeBps),
    fee: winFee(pot, config),
  }
}

/** When `round` is published, ms. */
export function roundAt(config: Pick<LongShotConfig, "drandGenesis">, round: bigint): number {
  return Number(roundPublishedAt(config.drandGenesis, round)) * 1000
}

/** When the pending bet's round is out, ms: undefined until its block, and so its target round, is found. */
export function shotLandsAt({
  config,
  pending,
}: Pick<LongShotSnapshot, "config" | "pending">): number | undefined {
  return pending?.targetRound === undefined ? undefined : roundAt(config, pending.targetRound)
}

/** What the pot screen shows at `now`, ms. */
export function longShotScene(snapshot: LongShotSnapshot, now: number): LongShotScene {
  const { game, pending } = snapshot
  if (game.stake > 0n)
    return { kind: "pending", mine: pending?.mine ?? false, landsAt: shotLandsAt(snapshot) }
  const endsAt = Number(game.openedAt + POT_TTL_S) * 1000
  if (game.pot === 0n || now >= endsAt) return { kind: "expired" }
  return { kind: "open", pot: game.pot, endsAt }
}

/**
 * The pot a bet stakes against now: the open pot, or, once the pending bet's round is out, the pot its settle leaves
 * (the bet's batch settles it first): the pot and its stake after a loss, a fresh seed after a win. Undefined while a
 * shot is in the air.
 */
export function playablePot(
  { game, config, pending }: Pick<LongShotSnapshot, "game" | "config" | "pending">,
  revealed: RevealedShot | undefined,
): bigint | undefined {
  if (game.stake === 0n) return game.pot > 0n ? game.pot : undefined
  if (!pending || revealed?.bet !== pending.bet) return undefined
  const pot = longShotPotAfterSettle(game, config, revealed.playerWon)
  return pot > 0n ? pot : undefined
}

/**
 * How the pending bet landed on `draw`: whether it won, and where on the dial the draw fell. A draw at the arc's edge is
 * held on its own side of it, which a float would blur.
 */
export function revealedShot(pending: PendingLongShot, draw: bigint): RevealedShot {
  const span = Number(pending.pot + pending.stake)
  const chance = Number(pending.stake) / span
  const at = Number(draw % (pending.pot + pending.stake)) / span
  const playerWon = longShotWins(draw, pending.pot, pending.stake)
  return {
    bet: pending.bet,
    playerWon,
    landed: playerWon ? Math.min(at, chance * (1 - 1e-9)) : Math.max(at, chance),
  }
}

/** How `placed` lands once revealed: a win pays the pot and the stake less the fee. */
export function revealedOutcome(
  placed: PlacedShot,
  revealed: RevealedShot,
  config: Pick<LongShotConfig, "feeBps">,
): ShotOutcome {
  const { pot, stake } = placed
  const won = revealed.playerWon
  return {
    won,
    pot,
    stake,
    payout: won ? longShotPayout(pot, stake, config.feeBps) : 0n,
    landed: revealed.landed,
  }
}

/**
 * How `placed` ended, read off the game after it: a loss adds the stake to the pot, a win seeds a new one (the seed, or
 * nothing, both below the pot and the stake). Undefined while it is pending, and once a later settle hides it.
 */
export function shotOutcome(
  placed: PlacedShot,
  game: Pick<LongShotGame, "bets" | "pot">,
  config: Pick<LongShotConfig, "feeBps">,
): ShotOutcome | undefined {
  if (game.bets !== placed.bet + 1n) return undefined
  const won = game.pot !== placed.pot + placed.stake
  const { pot, stake } = placed
  return { won, pot, stake, payout: won ? longShotPayout(pot, stake, config.feeBps) : 0n }
}
