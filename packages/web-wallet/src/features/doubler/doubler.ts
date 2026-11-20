/** What the doubler screens read off a game's state; every clock is an argument. */
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { DoublerConfig, DoublerGame } from "@obsidion/sdk"
import { usdFigure } from "../../ui/format"
import type { DoublerSnapshot } from "./doublerReads"

/** The contract's POT_TTL: a pot nobody bets on for this long goes to the treasury. */
export const POT_TTL_S = 172_800n
/** drand evmnet's seconds per round. */
export const DRAND_PERIOD_S = 3n

/** A flip this wallet placed, as this screen saw it. */
export interface PlacedFlip {
  flip: bigint
  pot: bigint
  stake: bigint
  heads: boolean
  /** Wall time it was sent, ms; stands in for its block's time until that is found. */
  at?: number
}

export interface FlipOutcome {
  won: boolean
  landedHeads: boolean
  stake: bigint
  /** What the bettor got back, 0n on a loss. */
  payout: bigint
}

export type DoublerScene =
  | { kind: "open"; pot: bigint; endsAt: number }
  | { kind: "expired" }
  | { kind: "pending"; mine: boolean; landsAt: number | undefined }

/** `$40` / `$0.50`: a game amount, in the wallet's stablecoin units. */
export function doublerAmount(atomic: bigint): string {
  return usdFigure(formatUnits(atomic, DEFAULT_DECIMALS))
}

/** `0:41` under an hour, `47:59:12` above. */
export function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`
}

/** The protocol's cut of a win on `pot`. */
export function winFee(pot: bigint, config: Pick<DoublerConfig, "feeBps">): bigint {
  return (pot * config.feeBps) / 10_000n
}

/** What a winning stake of `pot` pays back: the pot and the stake, less the fee. */
export function winPayout(pot: bigint, config: Pick<DoublerConfig, "feeBps">): bigint {
  return pot * 2n - winFee(pot, config)
}

/** When drand publishes `round`, ms. */
export function roundAt(config: Pick<DoublerConfig, "drandGenesis">, round: bigint): number {
  return Number(config.drandGenesis + (round - 1n) * DRAND_PERIOD_S) * 1000
}

/** The contract's target round: the first published at or after `t`, in seconds. */
export function roundAtOrAfter(config: Pick<DoublerConfig, "drandGenesis">, t: bigint): bigint {
  return (t - config.drandGenesis + DRAND_PERIOD_S - 1n) / DRAND_PERIOD_S + 1n
}

/**
 * When the pending flip's round is out, ms: from its target round once its block is found, else
 * from `placedAt`, the send time of a flip this wallet placed. Undefined for another's flip whose
 * block is not found yet.
 */
export function flipLandsAt(
  { config, pending }: Pick<DoublerSnapshot, "config" | "pending">,
  placedAt?: number,
): number | undefined {
  if (!pending) return undefined
  if (pending.targetRound !== undefined) return roundAt(config, pending.targetRound)
  const at =
    pending.betTimestamp !== undefined
      ? BigInt(pending.betTimestamp)
      : placedAt !== undefined
      ? BigInt(Math.ceil(placedAt / 1000))
      : undefined
  return at === undefined
    ? undefined
    : roundAt(config, roundAtOrAfter(config, at + config.settleDelay))
}

/** What the pot screen shows at `now`, ms. */
export function doublerScene(
  snapshot: DoublerSnapshot,
  now: number,
  placedAt?: number,
): DoublerScene {
  const { game, pending } = snapshot
  if (game.stake > 0n)
    return {
      kind: "pending",
      mine: pending?.mine ?? false,
      landsAt: flipLandsAt(snapshot, placedAt),
    }
  const endsAt = Number(game.openedAt + POT_TTL_S) * 1000
  if (game.pot === 0n || now >= endsAt) return { kind: "expired" }
  return { kind: "open", pot: game.pot, endsAt }
}

/**
 * How `placed` ended, read off the game after it: a loss adds the stake to the pot, a win seeds a
 * new one. Undefined while it is pending, and once a later flip hides it.
 */
export function flipOutcome(
  placed: PlacedFlip,
  game: Pick<DoublerGame, "flips" | "pot">,
  config: Pick<DoublerConfig, "feeBps">,
): FlipOutcome | undefined {
  if (game.flips !== placed.flip + 1n) return undefined
  const won = game.pot !== placed.pot + placed.stake
  return {
    won,
    landedHeads: won === placed.heads,
    stake: placed.stake,
    payout: won ? winPayout(placed.pot, config) : 0n,
  }
}
