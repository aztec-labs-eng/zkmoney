/**
 * The doubler's pure rules, mirrored from packages/contracts/doubler/contracts/doubler_contract/src/main.nr: the drand
 * round a bet targets, the nullifier that marks the block holding a bet, the coin a signature lands on, and what a
 * settle did to the game.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash, poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import type {
  DoublerConfig,
  DoublerGame,
  DoublerPastFlip,
  DoublerVariant,
  FlipResult,
} from "./types.js"

/** drand evmnet's seconds per round (`DRAND_PERIOD`). */
export const DRAND_PERIOD = 3n

/** drand evmnet's genesis, in unix seconds: every production game's `drand_genesis`. */
export const DRAND_EVMNET_GENESIS = 1_727_521_075n

/**
 * Seconds from a bet's block to the round that decides it in production games. A block carries the start of the slot
 * it is built for, and validators reject any proposal for that slot received later than one L1 slot and one block
 * before that start. So with an honest committee a bet's slot is fixed before its timestamp, and 3 s is margin.
 */
export const SETTLE_DELAY = 3n

/** `BET_SEPARATOR`: "DBET". */
const BET_SEPARATOR = 0x44424554

/** The contract's `Game` note as the utility view returns it. */
export interface RawGame {
  pot: bigint
  treasury: bigint
  opened_at: bigint
  stake: bigint
  heads: boolean
  player: AztecAddress
  flips: bigint
  /** A pot game's only: a classic game's notes have no holder. */
  holder?: AztecAddress
}

/** The contract's `Config` note as the utility view returns it. */
export interface RawConfig {
  token: AztecAddress
  admin: AztecAddress
  seed: bigint
  /** A classic game's only. */
  fee_bps?: bigint
  drand_genesis: bigint
  settle_delay: bigint
}

/** A `Game` note's packed fields, in the struct's order: a classic game's 7, or a pot game's 8 with the holder. */
export function gameNoteFields(items: Fr[]): RawGame {
  const [pot, treasury, openedAt, stake, heads, player, flips, holder] = items
  if (
    (items.length !== 7 && items.length !== 8) ||
    !pot ||
    !treasury ||
    !openedAt ||
    !stake ||
    !heads ||
    !player ||
    !flips
  ) {
    throw new WalletError("invariant", `a Game note has ${items.length} fields, not 7 or 8`)
  }
  return {
    pot: pot.toBigInt(),
    treasury: treasury.toBigInt(),
    opened_at: openedAt.toBigInt(),
    stake: stake.toBigInt(),
    heads: !heads.isZero(),
    player: AztecAddress.fromFields([player]),
    flips: flips.toBigInt(),
    ...(holder && { holder: AztecAddress.fromFields([holder]) }),
  }
}

export function decodeGame(raw: RawGame): DoublerGame {
  return {
    pot: BigInt(raw.pot),
    treasury: BigInt(raw.treasury),
    openedAt: BigInt(raw.opened_at),
    stake: BigInt(raw.stake),
    heads: Boolean(raw.heads),
    player: raw.player,
    flips: BigInt(raw.flips),
    holder: raw.holder ?? AztecAddress.ZERO,
  }
}

export function decodeConfig(raw: RawConfig, variant: DoublerVariant): DoublerConfig {
  return {
    variant,
    token: raw.token,
    admin: raw.admin,
    seed: BigInt(raw.seed),
    feeBps: BigInt(raw.fee_bps ?? 0n),
    drandGenesis: BigInt(raw.drand_genesis),
    settleDelay: BigInt(raw.settle_delay),
  }
}

/** `round_at_or_after`: the first round published at or after `t`. Round r is out at genesis + (r - 1) period. */
export function roundAtOrAfter(genesis: bigint, t: bigint): bigint {
  if (t < genesis)
    throw new WalletError("invariant", `time ${t} is before the drand genesis ${genesis}`)
  return (t - genesis + DRAND_PERIOD - 1n) / DRAND_PERIOD + 1n
}

/** When `round` is published, in unix seconds. */
export function roundPublishedAt(genesis: bigint, round: bigint): bigint {
  return genesis + (round - 1n) * DRAND_PERIOD
}

/** The round that decides a bet in a block stamped `betTimestamp`. */
export function targetRound(
  config: Pick<DoublerConfig, "drandGenesis" | "settleDelay">,
  betTimestamp: bigint,
): bigint {
  return roundAtOrAfter(config.drandGenesis, betTimestamp + config.settleDelay)
}

/** `bet_nullifier(flip)` siloed by the game: what `play` pushes and `settle` proves the block of. */
export async function betMarkerNullifier(game: AztecAddress, flip: bigint): Promise<Fr> {
  return siloNullifier(game, await poseidon2HashWithSeparator([new Fr(flip)], BET_SEPARATOR))
}

/** `heads_from_signature`: the low bit of a Poseidon2 hash of the signature's six limbs. */
export async function headsFromSignature(
  sigX: readonly [bigint, bigint, bigint],
  sigY: readonly [bigint, bigint, bigint],
): Promise<boolean> {
  const hash = await poseidon2Hash([...sigX, ...sigY].map((limb) => new Fr(limb)))
  return (hash.toBigInt() & 1n) === 1n
}

const BPS = 10_000n

/** What the winner of a classic game's pending flip is paid: the pot plus the stake, less the cut of the pot. */
export function winnerPayout(game: Pick<DoublerGame, "pot" | "stake">, feeBps: bigint): bigint {
  return game.pot + game.stake - (game.pot * feeBps) / BPS
}

/**
 * Whether a bet of `pot` runs its course in transfers of at most `maxTransfer`, the most the token moves at once: the
 * stake in, then a classic win's payout, or the doubled pot a "pot" game's holder withdraws. A transfer over it never
 * goes through, so a win past it could never be paid and would hold the game on its flip for good.
 */
export function betWithinTransferCap(
  pot: bigint,
  config: Pick<DoublerConfig, "variant" | "feeBps">,
  maxTransfer: bigint,
): boolean {
  const out = config.variant === "pot" ? pot * 2n : winnerPayout({ pot, stake: pot }, config.feeBps)
  return pot <= maxTransfer && out <= maxTransfer
}

/**
 * The pot a settle leaves, as the game's `settle` computes it. In a pot game the stake joins the pot whoever wins. In a
 * classic game a loss does the same, and a win empties the pot: the treasury, with the cut added, seeds a new one when
 * it holds the seed.
 */
export function potAfterSettle(
  game: Pick<DoublerGame, "pot" | "stake" | "treasury">,
  config: Pick<DoublerConfig, "variant" | "seed" | "feeBps">,
  won: boolean,
): bigint {
  if (config.variant === "pot" || !won) return game.pot + game.stake
  const treasury = game.treasury + (game.pot * config.feeBps) / BPS
  return treasury >= config.seed ? config.seed : 0n
}

/**
 * Whether the bet in state `bet` won, read from the state its settle left. A pot game's win hands the pot to the player.
 * A classic loss adds the stake to the pot and leaves the treasury as it was; a classic win cannot look like that, since
 * its new pot is the seed or 0 and its treasury moves by the cut minus any seed, where the cut is below the pot.
 */
function settledAsWin(bet: DoublerGame, after: DoublerGame, variant: DoublerVariant): boolean {
  if (variant === "pot") return after.holder.equals(bet.player)
  return !(after.pot === bet.pot + bet.stake && after.treasury === bet.treasury)
}

/** What a settle did, read from the game before and after it. */
export function decodeFlipResult(
  before: DoublerGame,
  after: DoublerGame,
  config: Pick<DoublerConfig, "variant" | "feeBps">,
): FlipResult {
  if (before.stake === 0n) throw new WalletError("doubler.noFlipPending")
  if (after.flips !== before.flips + 1n || after.stake !== 0n) {
    throw new WalletError(
      "invariant",
      `flip ${before.flips} did not settle into the game read after it`,
    )
  }
  const won = settledAsWin(before, after, config.variant)
  return {
    flip: before.flips,
    heads: won ? before.heads : !before.heads,
    won,
    payout: won && config.variant === "classic" ? winnerPayout(before, config.feeBps) : 0n,
    pot: after.pot,
  }
}

/**
 * The settled flips among a game's note states, newest first. `games` holds every state in the order the game wrote
 * them: by flips, then by the note's position. A state with a stake is a bet, and its settle is the first state after it
 * one flip on. When the next bet's batch settled it, the settled state was written and spent in that one tx and never
 * kept, so the next bet's state stands in: a play changes only the stake, side and player, so its pot, treasury and
 * holder are the settle's.
 */
export function flipHistory(
  games: readonly DoublerGame[],
  config: Pick<DoublerConfig, "variant" | "feeBps">,
): (Omit<DoublerPastFlip, "mine"> & { player: AztecAddress })[] {
  const past = games.flatMap((bet, i) => {
    if (bet.stake === 0n) return []
    const after = games.slice(i + 1).find((g) => g.flips === bet.flips + 1n)
    if (!after) return []
    const won = settledAsWin(bet, after, config.variant)
    return [
      {
        flip: bet.flips,
        heads: bet.heads,
        stake: bet.stake,
        won,
        payout: won && config.variant === "classic" ? winnerPayout(bet, config.feeBps) : 0n,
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
  config: Pick<DoublerConfig, "admin">,
  game: Pick<DoublerGame, "treasury">,
  from: AztecAddress,
  amount: bigint,
): void {
  if (!config.admin.equals(from)) {
    throw new WalletError(
      "doubler.notAdmin",
      `${from.toString()} is not ${config.admin.toString()}`,
    )
  }
  if (amount <= 0n || amount > game.treasury) {
    throw new WalletError("doubler.overTreasury", `${amount} of ${game.treasury}`)
  }
}
