/**
 * Long shot's pure rules, mirrored from packages/contracts/long_shot/contracts/long_shot_contract/src/main.nr: the
 * nullifier that marks the block holding a bet, the draw a signature makes, whether a stake wins it, and what a settle
 * did to the game. The drand clock (round_at_or_after and friends) is the doubler's, imported unchanged.
 */
import { Buffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import { WalletError } from "@obsidion/core/errors"
import { fetchBeacon } from "../doubler/drandWitness.js"
import type { LongShotConfig, LongShotGame, LongShotPastBet, LongShotResult } from "./types.js"

/** `BET_SEPARATOR`: "LBET". */
const BET_SEPARATOR = 0x4c424554
/** `DRAW_SEPARATOR`: "LSHT". */
const DRAW_SEPARATOR = 0x4c534854
const LOW_128 = (1n << 128n) - 1n
const BPS = 10_000n

/** The contract's `Game` note as the utility view returns it. */
export interface RawGame {
  pot: bigint
  treasury: bigint
  opened_at: bigint
  stake: bigint
  player: AztecAddress
  bets: bigint
}

/** The contract's `Config` note as the utility view returns it. */
export interface RawConfig {
  token: AztecAddress
  admin: AztecAddress
  seed: bigint
  fee_bps: bigint
  min_stake: bigint
  drand_genesis: bigint
  settle_delay: bigint
}

/** A `Game` note's packed fields, in the struct's order. */
export function gameNoteFields(items: Fr[]): RawGame {
  const [pot, treasury, openedAt, stake, player, bets] = items
  if (items.length !== 6 || !pot || !treasury || !openedAt || !stake || !player || !bets) {
    throw new WalletError("invariant", `a Long shot Game note has ${items.length} fields, not 6`)
  }
  return {
    pot: pot.toBigInt(),
    treasury: treasury.toBigInt(),
    opened_at: openedAt.toBigInt(),
    stake: stake.toBigInt(),
    player: AztecAddress.fromFields([player]),
    bets: bets.toBigInt(),
  }
}

export function decodeGame(raw: RawGame): LongShotGame {
  return {
    pot: BigInt(raw.pot),
    treasury: BigInt(raw.treasury),
    openedAt: BigInt(raw.opened_at),
    stake: BigInt(raw.stake),
    player: raw.player,
    bets: BigInt(raw.bets),
  }
}

export function decodeConfig(raw: RawConfig): LongShotConfig {
  return {
    token: raw.token,
    admin: raw.admin,
    seed: BigInt(raw.seed),
    feeBps: BigInt(raw.fee_bps),
    minStake: BigInt(raw.min_stake),
    drandGenesis: BigInt(raw.drand_genesis),
    settleDelay: BigInt(raw.settle_delay),
  }
}

/** `bet_nullifier(bet)` siloed by the game: what `play` pushes and `settle` proves the block of. */
export async function betMarkerNullifier(game: AztecAddress, bet: bigint): Promise<Fr> {
  return siloNullifier(game, await poseidon2HashWithSeparator([new Fr(bet)], BET_SEPARATOR))
}

/** `draw_from_signature`: the low 128 bits of a Poseidon2 hash of the signature's six limbs. */
export async function drawFromSignature(
  sigX: readonly [bigint, bigint, bigint],
  sigY: readonly [bigint, bigint, bigint],
): Promise<bigint> {
  const hash = await poseidon2HashWithSeparator(
    [...sigX, ...sigY].map((limb) => new Fr(limb)),
    DRAW_SEPARATOR,
  )
  return hash.toBigInt() & LOW_128
}

/** A 32-byte big-endian coordinate as noir-bignum's 120-bit limbs, least significant first. */
function coordinateLimbs(bytes: Uint8Array): [bigint, bigint, bigint] {
  const x = BigInt(`0x${Buffer.from(bytes).toString("hex")}`)
  const mask = (1n << 120n) - 1n
  return [x & mask, (x >> 120n) & mask, x >> 240n]
}

/**
 * The draw round `round` makes, read off its beacon before any settle: `fetchBeacon` checks the signature against
 * drand's key, and the draw is the contract's own rule. It skips the settle witness, which costs several times the
 * check. Throws until the round is published.
 */
export async function revealLongShotDraw(
  round: bigint,
  fetchFn: typeof fetch = fetch,
): Promise<bigint> {
  const { signature } = await fetchBeacon(round, fetchFn)
  return drawFromSignature(
    coordinateLimbs(signature.subarray(0, 32)),
    coordinateLimbs(signature.subarray(32)),
  )
}

/** `wins`: a stake wins with probability stake / (pot + stake), when the draw modulo pot + stake is below it. */
export function wins(draw: bigint, pot: bigint, stake: bigint): boolean {
  return draw % (pot + stake) < stake
}

/** What a winning stake against `pot` is paid: the pot plus the stake, less the protocol's cut of the pot. */
export function winnerPayout(pot: bigint, stake: bigint, feeBps: bigint): bigint {
  return pot + stake - (pot * feeBps) / BPS
}

/** The multiple a stake plays for: (pot + stake) / stake, the inverse of its chance. */
export function multipleOf(pot: bigint, stake: bigint): number {
  return Number(pot + stake) / Number(stake)
}

/** The longest shot a pot offers: a stake of the minimum, for pot / minStake + 1. */
export function maxMultiple(pot: bigint, minStake: bigint): number {
  return multipleOf(pot, minStake)
}

/**
 * The stake that plays for `multiple` against `pot`: pot / (multiple - 1), rounded up to a base unit so the shot is
 * never longer than asked, then held between the minimum stake and the pot.
 */
export function stakeForMultiple(pot: bigint, multiple: number, minStake: bigint): bigint {
  if (!(multiple > 1)) throw new WalletError("invariant", `a multiple of ${multiple} is not a shot`)
  // Six decimals of the multiple are plenty: the stake is rounded to a base unit anyway.
  const scale = 1_000_000n
  const m = BigInt(Math.round((multiple - 1) * Number(scale)))
  const stake = (pot * scale + m - 1n) / m
  if (stake < minStake) return minStake
  return stake > pot ? pot : stake
}

/**
 * Refuses a stake `play` would revert, before anything is signed: below the game's minimum (the shot is longer than
 * the pot offers), or above the pot (shorter than an even 2x).
 */
export function assertStake(
  config: Pick<LongShotConfig, "minStake">,
  pot: bigint,
  stake: bigint,
): void {
  if (stake < config.minStake) {
    throw new WalletError("longShot.stakeBelowMinimum", `${stake} < ${config.minStake}`)
  }
  if (stake > pot) throw new WalletError("longShot.stakeAbovePot", `${stake} > ${pot}`)
}

/**
 * The pot a settle leaves, as `settle` and `seed_pot` compute it. A loss adds the stake to the pot. A win empties it,
 * and the treasury, with the cut added, seeds a new pot when it holds the seed.
 */
export function potAfterSettle(
  game: Pick<LongShotGame, "pot" | "stake" | "treasury">,
  config: Pick<LongShotConfig, "seed" | "feeBps">,
  won: boolean,
): bigint {
  if (!won) return game.pot + game.stake
  const treasury = game.treasury + (game.pot * config.feeBps) / BPS
  return treasury >= config.seed ? config.seed : 0n
}

/**
 * Whether the settle from `bet` to `after` lost. A loss adds the stake to the pot and leaves the treasury as it was. A
 * win cannot look like that: its new pot is the seed or 0, both below the pot it was staked against plus the stake.
 */
function lost(bet: LongShotGame, after: LongShotGame): boolean {
  return after.pot === bet.pot + bet.stake && after.treasury === bet.treasury
}

/** What a settle did, read from the game before and after it. */
export function decodeBetResult(
  before: LongShotGame,
  after: LongShotGame,
  feeBps: bigint,
): LongShotResult {
  if (before.stake === 0n) throw new WalletError("longShot.noBetPending")
  if (after.bets !== before.bets + 1n || after.stake !== 0n) {
    throw new WalletError(
      "invariant",
      `bet ${before.bets} did not settle into the game read after it`,
    )
  }
  const won = !lost(before, after)
  return {
    bet: before.bets,
    pot: before.pot,
    stake: before.stake,
    won,
    payout: won ? winnerPayout(before.pot, before.stake, feeBps) : 0n,
  }
}

/**
 * The settled bets among a game's note states, newest first. `games` holds every state in the order the game wrote
 * them: by bets, then by the note's position. A state with a stake is a bet, and its settle is the first state after it
 * one bet on. When the next bet's batch settled it, the settled state was written and spent in that one tx and never
 * kept, so the next bet's state stands in: a play changes only the stake and player, so its pot and treasury are the
 * settle's.
 */
export function betHistory(
  games: readonly LongShotGame[],
  feeBps: bigint,
): (Omit<LongShotPastBet, "mine"> & { player: AztecAddress })[] {
  const past = games.flatMap((bet, i) => {
    if (bet.stake === 0n) return []
    const after = games.slice(i + 1).find((g) => g.bets === bet.bets + 1n)
    if (!after) return []
    const won = !lost(bet, after)
    return [
      {
        bet: bet.bets,
        pot: bet.pot,
        stake: bet.stake,
        won,
        payout: won ? winnerPayout(bet.pot, bet.stake, feeBps) : 0n,
        potAfter: after.pot,
        player: bet.player,
      },
    ]
  })
  return past.reverse()
}

/**
 * Refuses a treasury withdrawal `withdraw_treasury` would revert, before anything is signed: one not from the game's
 * admin, or of more than the treasury. A withdrawal of nothing is refused too.
 */
export function assertTreasuryWithdrawal(
  config: Pick<LongShotConfig, "admin">,
  game: Pick<LongShotGame, "treasury">,
  from: AztecAddress,
  amount: bigint,
): void {
  if (!config.admin.equals(from)) {
    throw new WalletError(
      "longShot.notAdmin",
      `${from.toString()} is not ${config.admin.toString()}`,
    )
  }
  if (amount <= 0n || amount > game.treasury) {
    throw new WalletError("longShot.overTreasury", `${amount} of ${game.treasury}`)
  }
}
