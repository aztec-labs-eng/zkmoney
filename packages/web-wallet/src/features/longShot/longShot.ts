/** What the Long shot screens read off a game's state; every clock is an argument. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OperationRecord } from "@obsidion/front-core"
import {
  longShotPayout,
  longShotPotAfterSettle,
  longShotWins,
  maxMultiple,
  maxMultipleForStake,
  multipleOf,
  prizeForMultiple,
  roundPublishedAt,
  stakeForMultiple,
  type LongShotConfig,
  type LongShotGame,
  type PendingLongShot,
} from "@obsidion/sdk"
import type { LongShotSnapshot } from "./longShotReads"

/** The contract's POT_TTL: a pot nobody bets on for this long goes to the treasury. */
export const POT_TTL_S = 172_800n

/** The multipliers offered with one tap. */
export const PRESETS = [2, 10, 100, 1000] as const

/** The multiplier a screen opens on when the chosen stake supports it. */
const DEFAULT_MULTIPLE = 10

/** A chance's precision, in parts of a percent. */
const PRECISION = 10n ** 12n

/** The slider's steps from 2x to the stake's maximum multiplier against the pot. */
export const SLIDER_STEPS = 1000

/** Candidate dollar stakes for quick-pick chips, in whole cents (scaled to DEFAULT_DECIMALS). */
const STAKE_LADDER_CENTS = [
  1n,
  5n,
  10n,
  25n,
  50n,
  100n,
  200n,
  500n,
  1_000n,
  2_500n,
  5_000n,
  10_000n,
  25_000n,
  50_000n,
  100_000n,
] as const

const CENT = 10n ** BigInt(DEFAULT_DECIMALS - 2)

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
  prize: bigint
  /** The bet still proves: the dial rests until its tx is sent, as the spin would fight the proof for the CPU. */
  proving?: boolean
  /** When its round is predicted out, ms, from the slot it was sent in: shown until its block is found. */
  predictedAt?: number
}

export interface ShotOutcome {
  won: boolean
  pot: bigint
  stake: bigint
  prize: bigint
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
  const integer = (rounded / scale).toLocaleString("en-US")
  if (!fraction) return `$${integer}`
  return `$${integer}.${fraction.length === 1 ? `${fraction}0` : fraction}`
}

function leadingZeros(fraction: bigint): number {
  if (fraction === 0n) return 0
  return DEFAULT_DECIMALS - fraction.toString().length
}

/** Up to four clean quick-pick stake amounts in `[minStake, pot]`, spread across the playable range. */
export function stakePresets(
  pot: bigint,
  config: Pick<LongShotConfig, "minStake">,
): readonly bigint[] {
  if (pot < config.minStake || pot === 0n) return []
  const candidates = STAKE_LADDER_CENTS.map((c) => c * CENT).filter(
    (amount) => amount >= config.minStake && amount <= pot,
  )
  if (candidates.length === 0) return [config.minStake]
  if (candidates.length <= 4) return candidates
  // Favor the upper playable range (ending around pot/2 or pot) so the four chips feel tailored to this pot's scale.
  const top = candidates.filter((c) => c * 2n <= pot)
  const pool = top.length >= 4 ? top : candidates
  const last = pool.length - 1
  const picks = [
    pool[Math.max(0, last - 4)]!,
    pool[Math.max(0, last - 2)]!,
    pool[Math.max(0, last - 1)]!,
    pool[last]!,
  ]
  return picks.filter((value, i, arr) => arr.indexOf(value) === i)
}

/** The stake a screen starts on: an inviting middle chip within `[minStake, pot]`. */
export function defaultStake(pot: bigint, config: Pick<LongShotConfig, "minStake">): bigint {
  const presets = stakePresets(pot, config)
  if (presets.length === 0) return config.minStake
  return presets[Math.min(1, presets.length - 1)]!
}

/** Clamps a chosen stake into `[minStake, pot]`. */
export function clampStake(
  stake: bigint,
  pot: bigint,
  config: Pick<LongShotConfig, "minStake">,
): bigint {
  if (pot <= config.minStake) return config.minStake
  if (stake < config.minStake) return config.minStake
  if (stake > pot) return pot
  return stake
}

/** The highest multiple `pot` offers at `minStake`, at least 2. */
export function longestShot(pot: bigint, config: Pick<LongShotConfig, "minStake">): number {
  return Math.max(2, maxMultiple(pot, config.minStake))
}

/** The highest multiple `pot` offers for a chosen `stake`, at least 2. */
export function stakeMaxMultiple(pot: bigint, stake: bigint): number {
  return Math.max(2, maxMultipleForStake(pot, stake))
}

/** The opening multiple for `stake` against `pot`. */
export function defaultMultiple(
  pot: bigint,
  stakeOrConfig: bigint | Pick<LongShotConfig, "minStake">,
): number {
  const max =
    typeof stakeOrConfig === "bigint"
      ? stakeMaxMultiple(pot, stakeOrConfig)
      : longestShot(pot, stakeOrConfig)
  return Math.min(DEFAULT_MULTIPLE, Math.floor(max))
}

/** The exact prize for `multiple` on `stake`, capped to `pot` and at least `stake`. */
export function shotPrize(pot: bigint, stake: bigint, multiple: number): bigint {
  return prizeForMultiple(stake, Math.max(2, multiple), pot)
}

/** The stake for `multiple` when targeting the entire `pot`, clamped to `[minStake, pot]`. */
export function shotStake(
  pot: bigint,
  multiple: number,
  config: Pick<LongShotConfig, "minStake">,
): bigint {
  if (pot === 0n) return config.minStake
  return stakeForMultiple(pot, Math.max(2, multiple), config.minStake)
}

/** The smallest pot that unlocks `multiple` at `minStake`. */
export function potUnlocking(multiple: number, config: Pick<LongShotConfig, "minStake">): bigint {
  return config.minStake * BigInt(Math.max(1, Math.ceil(multiple) - 1))
}

/** The slider position of `multiple` on a logarithmic scale from 2x to `max`. */
export function sliderStep(multiple: number, max: number): number {
  if (max <= 2) return 0
  const ratio = Math.log(Math.max(2, Math.min(multiple, max)) / 2) / Math.log(max / 2)
  return Math.round(ratio * SLIDER_STEPS)
}

/** The multiple a slider position stands for, snapped to an integer from 2x to `max`. */
export function sliderMultiple(step: number, max: number): number {
  if (max <= 2) return 2
  const clamped = Math.max(0, Math.min(SLIDER_STEPS, step))
  if (clamped === SLIDER_STEPS) return Math.floor(max)
  return Math.max(
    2,
    Math.min(Math.floor(max), Math.round(2 * (max / 2) ** (clamped / SLIDER_STEPS))),
  )
}

/** `50%`, `10%`, `1%`, `0.1%`, `0.0999%`: the exact win chance `stake / (prize + stake)`. */
export function chancePercent(prize: bigint, stake: bigint): string {
  const total = prize + stake
  if (total === 0n) return "0%"
  const percent = Number((stake * 100n * PRECISION) / total) / Number(PRECISION)
  return `${Number(percent.toPrecision(3))}%`
}

/** What a bet of `(stake, prize)` against `pot` pays, its fee, and its real multiple. */
export function shotTerms(
  pot: bigint,
  stake: bigint,
  prize: bigint,
  config: Pick<LongShotConfig, "feeBps">,
) {
  const gross = prize + stake
  const payout = longShotPayout(prize, stake, config.feeBps)
  const multiple = multipleOf(prize, stake)
  const remainingPot = pot > prize ? pot - prize : 0n
  return {
    multiple,
    payout,
    fee: gross - payout,
    wholePot: prize === pot,
    remainingPot,
  }
}

/**
 * When a loss landed within 5% of the wheel from the win arc, returns how close it was in percent (e.g. `1.2` for 1.2%).
 * Undefined for wins, misses further away, or outcomes without a known draw position.
 */
export function nearMissGapPercent(outcome: ShotOutcome): number | undefined {
  if (outcome.won || outcome.landed === undefined) return undefined
  const total = Number(outcome.prize + outcome.stake)
  if (total <= 0) return undefined
  const chance = Number(outcome.stake) / total
  const dist = Math.min(Math.max(0, outcome.landed - chance), Math.max(0, 1 - outcome.landed))
  if (dist > 0.05) return undefined
  return Math.max(0.1, Math.round(dist * 1000) / 10)
}

/** When a drand round is published, ms. */
function roundAt(config: Pick<LongShotConfig, "drandGenesis">, round: bigint) {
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
 * (the bet's batch settles it first): the pot and its stake after a loss, the remaining pot after a partial win, or a
 * fresh seed after a full win. Undefined while a shot is in the air.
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
  const total = pending.prize + pending.stake
  const span = Number(total)
  const chance = Number(pending.stake) / span
  const at = Number(draw % total) / span
  const playerWon = longShotWins(draw, pending.prize, pending.stake)
  return {
    bet: pending.bet,
    playerWon,
    landed: playerWon ? Math.min(at, chance * (1 - 1e-9)) : Math.max(at, chance),
  }
}

/** How `placed` lands once revealed: a win pays the prize and the stake less the fee. */
export function revealedOutcome(
  placed: PlacedShot,
  revealed: RevealedShot,
  config: Pick<LongShotConfig, "feeBps">,
): ShotOutcome {
  const { pot, stake, prize } = placed
  const won = revealed.playerWon
  return {
    won,
    pot,
    stake,
    prize,
    payout: won ? longShotPayout(prize, stake, config.feeBps) : 0n,
    landed: revealed.landed,
  }
}

/**
 * How `placed` ended, read off the game after it: a loss adds the stake to the pot, a win leaves `pot - prize` or seeds
 * a new pot. Undefined while it is pending, and once a later settle hides it.
 */
export function shotOutcome(
  placed: PlacedShot,
  game: Pick<LongShotGame, "bets" | "pot">,
  config: Pick<LongShotConfig, "feeBps">,
): ShotOutcome | undefined {
  if (game.bets !== placed.bet + 1n) return undefined
  const won = game.pot !== placed.pot + placed.stake
  const { pot, stake, prize } = placed
  return { won, pot, stake, prize, payout: won ? longShotPayout(prize, stake, config.feeBps) : 0n }
}
