/** What the doubler screens read off a game's state; every clock is an argument. */
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OperationRecord } from "@obsidion/front-core"
import { type DoublerConfig, type DoublerGame, potAfterSettle } from "@obsidion/sdk"
import { usdFigure } from "../parts/format"
import type { DoublerSnapshot } from "./doublerReads"

/** The contract's POT_TTL: a pot nobody bets on for this long goes to the treasury. */
export const POT_TTL_S = 172_800n
/** drand evmnet's seconds per round. */
export const DRAND_PERIOD_S = 3n

/**
 * Whether this account's claim of a win in `fragment` still runs. Until it lands the chain shows the flip pending, and
 * a bet's batch would settle that same flip and race the claim for its nullifier.
 */
export function claimRunning(records: readonly OperationRecord[], fragment: string): boolean {
  return records.some(
    (r) => r.kind === "doubler-claim" && r.payload.game === fragment && r.endedAt === undefined,
  )
}

/** A flip this wallet placed, as this screen saw it. */
export interface PlacedFlip {
  flip: bigint
  pot: bigint
  stake: bigint
  heads: boolean
  /** The bet still proves: the coin rests until its tx is sent, as the spin would fight the proof for the CPU. */
  proving?: boolean
  /** When its round is predicted out, ms, from the slot it was sent in: shown until its block is found. */
  predictedAt?: number
}

export interface FlipOutcome {
  won: boolean
  landedHeads: boolean
  stake: bigint
  /** What the bettor got back, 0n on a loss. A "pot" game pays nothing out: a win's payout is the pot it now holds. */
  payout: bigint
  /** The pot the flip left: doubled after a loss, and on a "pot" game after a win too. */
  potAfter: bigint
}

/** A pending flip whose round is out: the side it landed on, read before any settle. */
export interface RevealedFlip {
  flip: bigint
  landedHeads: boolean
  /** Whether the flip's player won. */
  playerWon: boolean
}

export type DoublerScene =
  /** `endsAt`: when the house's pot expires; a player's pot never does. */
  | { kind: "open"; pot: bigint; endsAt: number | undefined }
  /** The house's pot timed out. */
  | { kind: "expired" }
  /** No pot is open: the treasury could not reseed it after a win. */
  | { kind: "empty" }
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

/** When the pending flip's round is out, ms: undefined until its bet's block, and so its target round, is found. */
export function flipLandsAt({
  config,
  pending,
}: Pick<DoublerSnapshot, "config" | "pending">): number | undefined {
  return pending?.targetRound === undefined ? undefined : roundAt(config, pending.targetRound)
}

/** What the pot screen shows at `now`, ms. */
export function doublerScene(snapshot: DoublerSnapshot, now: number): DoublerScene {
  const { game, pending } = snapshot
  if (game.stake > 0n)
    return {
      kind: "pending",
      mine: pending?.mine ?? false,
      landsAt: flipLandsAt(snapshot),
    }
  if (game.pot === 0n) return { kind: "empty" }
  if (!game.holder.isZero()) return { kind: "open", pot: game.pot, endsAt: undefined }
  const endsAt = Number(game.openedAt + POT_TTL_S) * 1000
  return now >= endsAt ? { kind: "expired" } : { kind: "open", pot: game.pot, endsAt }
}

/**
 * The pot a bet stakes now: the open pot, or, once the pending flip's round is out, the pot its settle leaves (the
 * bet's batch settles it first): doubled after a loss, a fresh seed after a win. Undefined while a flip is in the air.
 */
export function playablePot(
  { game, config, pending }: Pick<DoublerSnapshot, "game" | "config" | "pending">,
  revealed: RevealedFlip | undefined,
): bigint | undefined {
  if (game.stake === 0n) return game.pot > 0n ? game.pot : undefined
  if (!pending || revealed?.flip !== pending.flip) return undefined
  const pot = potAfterSettle(game, config, revealed.playerWon)
  return pot > 0n ? pot : undefined
}

/**
 * How far before its slot a block stops taking txs: one L1 slot and one block. Proposers build ahead, for the next
 * slot, until then; a block carries the start of the slot it was built for.
 */
const BUILD_LEAD_S = 18

/**
 * When a flip sent at `now`, ms, is predicted to land: its block carries the start of the slot being built when it
 * arrives, the slot after the one whose build window is still open, and its round is the first at or after that plus
 * the settle delay.
 */
export function predictedLandsAt(
  config: Pick<DoublerConfig, "drandGenesis" | "settleDelay">,
  grid: { l1GenesisTime: number; slotDuration: number },
  now: number,
): number {
  const t = Math.floor(now / 1000) + BUILD_LEAD_S
  const slotStart = t - ((t - grid.l1GenesisTime) % grid.slotDuration) + grid.slotDuration
  return roundAt(config, roundAtOrAfter(config, BigInt(slotStart) + config.settleDelay))
}

/** How `placed` lands on `landedHeads`: a win pays the pot and the stake less the fee, or holds them on a "pot" game. */
export function revealedOutcome(
  placed: PlacedFlip,
  landedHeads: boolean,
  config: Pick<DoublerConfig, "feeBps">,
): FlipOutcome {
  const won = landedHeads === placed.heads
  return {
    won,
    landedHeads,
    stake: placed.stake,
    payout: won ? winPayout(placed.pot, config) : 0n,
    potAfter: placed.pot + placed.stake,
  }
}

/**
 * How `placed` ended, read off the game after it: a loss adds the stake to the pot, a win seeds a
 * new one. Undefined while it is pending, and once a later flip hides it.
 */
export function flipOutcome(
  placed: PlacedFlip,
  game: Pick<DoublerGame, "flips" | "pot">,
  config: Pick<DoublerConfig, "feeBps" | "variant">,
): FlipOutcome | undefined {
  // A "pot" game's pot doubles either way: only the holder tells, which the game's history reads.
  if (config.variant === "pot" || game.flips !== placed.flip + 1n) return undefined
  const won = game.pot !== placed.pot + placed.stake
  return revealedOutcome(placed, won === placed.heads, config)
}

/** Who holds a "pot" game's pot, as this wallet sees it. */
export type PotHold =
  | { by: "house" | "player" }
  /**
   * `withdraw`: `"now"`; `"settleFirst"` while the flip that leaves it held here is pending with its round out, so the
   * withdrawal settles it first; undefined while a flip that may take it is in the air.
   */
  | { by: "you"; amount: bigint; withdraw: "now" | "settleFirst" | undefined }

/**
 * Who holds the pot once the pending flip, if its round is out, settles: this wallet when it won that flip or held the
 * pot through another's loss. Undefined on a classic game, whose winner is paid at once.
 */
export function potHold(
  { game, config, pending, holding }: DoublerSnapshot,
  revealed: RevealedFlip | undefined,
): PotHold | undefined {
  if (config.variant !== "pot") return undefined
  const landed = pending && revealed?.flip === pending.flip ? revealed : undefined
  if (landed) {
    if (landed.playerWon ? pending?.mine : holding)
      return { by: "you", amount: game.pot + game.stake, withdraw: "settleFirst" }
    if (landed.playerWon) return { by: "player" }
  } else if (holding) {
    return { by: "you", amount: game.pot, withdraw: game.stake === 0n ? "now" : undefined }
  }
  return game.holder.isZero() ? { by: "house" } : { by: "player" }
}
