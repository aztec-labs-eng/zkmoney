/**
 * Hot potato's pure rules, mirrored from packages/contracts/doubler/contracts/hot_potato/src/main.nr: the price a grab
 * leaves, the nullifier that marks the block holding a grab, the deadline, the payout, and the grabs a game's notes
 * record.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import { type ErrorCode, WalletError } from "@obsidion/core/errors"
import type { HotPotatoConfig, HotPotatoGame, HotPotatoParams, PastGrab } from "./types.js"

/** `MIN_TIMER`: a timer must leave the next player time to see a grab, prove theirs and land it. */
export const MIN_TIMER = 180n
/** `MAX_TIMER`: a grab's include-by is its deadline, and no tx lands more than 24 hours past its anchor. */
export const MAX_TIMER = 86_400n
export const MAX_STEP_BPS = 10_000n
export const MAX_FEE_BPS = 5_000n

/** `GRAB_SEPARATOR`: "HPGR". */
const GRAB_SEPARATOR = 0x48504752

const BPS = 10_000n

/** The contract's `Game` note as the utility view returns it. */
export interface RawGame {
  pot: bigint
  price: bigint
  paid: bigint
  holder: AztecAddress
  grabs: bigint
  over: boolean
}

/** The contract's `Config` note as the utility view returns it. */
export interface RawConfig {
  token: AztecAddress
  admin: AztecAddress
  seed: bigint
  price: bigint
  step_bps: bigint
  fee_bps: bigint
  timer: bigint
}

export function decodeGame(raw: RawGame): HotPotatoGame {
  return {
    pot: BigInt(raw.pot),
    price: BigInt(raw.price),
    paid: BigInt(raw.paid),
    holder: raw.holder,
    grabs: BigInt(raw.grabs),
    over: Boolean(raw.over),
  }
}

export function decodeConfig(raw: RawConfig): HotPotatoConfig {
  return {
    token: raw.token,
    admin: raw.admin,
    seed: BigInt(raw.seed),
    price: BigInt(raw.price),
    stepBps: BigInt(raw.step_bps),
    feeBps: BigInt(raw.fee_bps),
    timer: BigInt(raw.timer),
  }
}

/** A `Game` note's packed fields, in the struct's order. */
export function gameNoteFields(items: Fr[]): RawGame {
  const [pot, price, paid, holder, grabs, over] = items
  if (items.length !== 6 || !pot || !price || !paid || !holder || !grabs || !over) {
    throw new WalletError("invariant", `a hot potato Game note has ${items.length} fields, not 6`)
  }
  return {
    pot: pot.toBigInt(),
    price: price.toBigInt(),
    paid: paid.toBigInt(),
    holder: AztecAddress.fromFields([holder]),
    grabs: grabs.toBigInt(),
    over: !over.isZero(),
  }
}

/** `next_price`: the price after a grab at `price`. */
export function nextPrice(config: Pick<HotPotatoConfig, "stepBps">, price: bigint): bigint {
  return price + (price * config.stepBps) / BPS
}

/** The opener's cut of `pot`. */
export function potFee(pot: bigint, config: Pick<HotPotatoConfig, "feeBps">): bigint {
  return (pot * config.feeBps) / BPS
}

/** What the holder takes from `pot`: all of it less the fee. */
export function holderPayout(pot: bigint, config: Pick<HotPotatoConfig, "feeBps">): bigint {
  return pot - potFee(pot, config)
}

/** When a holder whose grab landed in a block stamped `grabTimestamp` wins, unix seconds. */
export function deadlineOf(config: Pick<HotPotatoConfig, "timer">, grabTimestamp: bigint): bigint {
  return grabTimestamp + config.timer
}

/** `grab_nullifier(grab)` siloed by the game: what `grab` pushes, and the next grab and `settle` prove the block of. */
export async function grabMarkerNullifier(game: AztecAddress, grab: bigint): Promise<Fr> {
  return siloNullifier(game, await poseidon2HashWithSeparator([new Fr(grab)], GRAB_SEPARATOR))
}

/** Refuses terms `open` would revert on, before anything is signed. */
export function assertHotPotatoParams(params: HotPotatoParams): void {
  const { seed, price, stepBps, feeBps, timer } = params
  if (seed < 0n) throw new WalletError("hotPotato.invalidTerms", `seed ${seed}`)
  if (price <= 0n) throw new WalletError("hotPotato.invalidTerms", `price ${price}`)
  if (stepBps < 0n || stepBps > MAX_STEP_BPS) {
    throw new WalletError("hotPotato.invalidTerms", `step ${stepBps} bps`)
  }
  if (feeBps < 0n || feeBps > MAX_FEE_BPS) {
    throw new WalletError("hotPotato.invalidTerms", `fee ${feeBps} bps`)
  }
  if (timer < MIN_TIMER || timer > MAX_TIMER) {
    throw new WalletError("hotPotato.invalidTerms", `timer ${timer} s`)
  }
}

/**
 * Every grab among a game's note states, newest first. `games` holds every state the game wrote; a state after grab
 * k names its holder and what it paid. A settle or cancel rewrites the last state with `over` set, so states are keyed
 * by their grab count.
 */
export function grabHistory(
  games: readonly HotPotatoGame[],
): (Omit<PastGrab, "mine"> & { holder: AztecAddress })[] {
  const byGrab = new Map<bigint, HotPotatoGame>()
  for (const g of games) if (g.grabs > 0n && !byGrab.has(g.grabs)) byGrab.set(g.grabs, g)
  return [...byGrab.values()]
    .sort((a, b) => Number(b.grabs - a.grabs))
    .map((g) => ({ grab: g.grabs - 1n, paid: g.paid, holder: g.holder }))
}

/**
 * Turns a contract refusal in a failed simulation into its typed error, so a screen can say what happened; any other
 * error passes through.
 */
export function hotPotatoRefusal(error: unknown): unknown {
  const message = error instanceof Error ? error.message : String(error)
  const refusals: [string, ErrorCode][] = [
    ["price moved", "hotPotato.priceMoved"],
    ["game moved", "hotPotato.priceMoved"],
    ["timer ran out", "hotPotato.timerRanOut"],
    ["timer still running", "hotPotato.timerRunning"],
    ["game over", "hotPotato.over"],
    ["nobody grabbed", "hotPotato.noHolder"],
    ["someone grabbed", "hotPotato.grabbed"],
    ["only admin", "hotPotato.notAdmin"],
  ]
  const found = refusals.find(([text]) => message.includes(text))
  return found ? new WalletError(found[1], message) : error
}
