import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Fr } from "@aztec-labs/aztec.js/fields"

/**
 * Long shot is one never-deployed contract per link, like the doubler: its address is a function of its class and keys
 * derived from the link's secret, and its state is a private note anyone holding the link can read. A player stakes S
 * against the pot P and wins the pot with probability exactly S / (P + S). See
 * packages/contracts/long_shot/contracts/long_shot_contract/src/main.nr.
 */

/** What a Long shot link carries. A short link carries only `seed`; the rest comes from its locator payload. */
export interface LongShotLink {
  secret: Fr
  classId: Fr
  chainId: number
  rollupVersion: number
  seed?: Uint8Array
}

/** The contract's `Config` note. */
export interface LongShotConfig {
  token: AztecAddress
  admin: AztecAddress
  seed: bigint
  feeBps: bigint
  /** The smallest stake: the longest shot on a pot P is P / minStake + 1. */
  minStake: bigint
  drandGenesis: bigint
  settleDelay: bigint
}

/** The contract's `Game` note. stake === 0n means no bet is pending. */
export interface LongShotGame {
  pot: bigint
  treasury: bigint
  openedAt: bigint
  stake: bigint
  /** What the pending bet wins from the pot on a hit: stake <= prize <= pot (0n when idle). */
  prize: bigint
  /** The pending bet's bet address, or zero. Never a main account. */
  player: AztecAddress
  /** Settled bets. The pending bet, if any, is bet number `bets`. */
  bets: bigint
}

/** The pending bet, with the block that holds it once found. */
export interface PendingLongShot {
  bet: bigint
  pot: bigint
  stake: bigint
  prize: bigint
  /** Unset until the bet's block is found on chain. */
  betBlock?: number
  betTimestamp?: number
  /** The first drand round at least settleDelay after betTimestamp. */
  targetRound?: bigint
  /** Whether this wallet placed it, from one of its own bet addresses. */
  mine: boolean
}

/** A settled bet of a game, read off the game's own notes. */
export interface LongShotPastBet {
  bet: bigint
  /** The pot it was staked against. */
  pot: bigint
  stake: bigint
  prize: bigint
  won: boolean
  /** What the player got back, 0n on a loss. */
  payout: bigint
  /** The pot its settle left: pot + stake after a loss, pot - prize (or reseeded seed / 0) after a win. */
  potAfter: bigint
  /** Whether this wallet placed it, from one of its own bet addresses; false without a signer. */
  mine: boolean
}

export interface LongShotResult {
  bet: bigint
  pot: bigint
  stake: bigint
  prize: bigint
  won: boolean
  /** What the player got back, 0n on a loss. */
  payout: bigint
}

/**
 * What a send hands back before the chain decides: the operation it belongs to, and the hash, saved before the node
 * receives the transaction.
 */
export interface LongShotSendOptions {
  operationId?: string
  onTxHash?: (txHash: string, tx: { expiresAtMs: number }) => Promise<void>
}

/** A play's options: a send's, and a call once the passkey approves the funding, before the proof begins. */
export interface LongShotPlayOptions extends LongShotSendOptions {
  onAuthorized?: () => void
}

/** A new game's terms: its first pot, the protocol's cut of each won pot, the smallest stake, and the treasury. */
export interface LongShotGameParams {
  /** The pot every round opens with, paid from the treasury. */
  seed: bigint
  feeBps: bigint
  minStake: bigint
  /** What the creator moves into the game from the main account. */
  treasury: bigint
}

/** A game this wallet opened: its link and the short-link fragment that shares it. */
export interface CreatedLongShotGame {
  link: LongShotLink
  /** The game's address, which the link derives. */
  game: AztecAddress
  shortFragment: string
}

/** Everything the Long shot screens need. Every method reads or writes the real chain; nothing is simulated. */
export interface LongShotClient {
  game(): Promise<LongShotGame>
  config(): Promise<LongShotConfig>
  pending(): Promise<PendingLongShot | undefined>
  /**
   * Readies a bet of `stake` for `prize` against `expectedPot`, so `play` sends straight after the passkey. Call it
   * once the player settles on terms; `play` prepares the bet itself when this has not run.
   */
  prepare(expectedPot: bigint, stake: bigint, prize: bigint): Promise<void>
  /**
   * Stakes `stake` to win `prize` against `expectedPot` from a fresh bet address funded from the main account, in one
   * ClaimFPC-sponsored batch. A pending bet nobody settled yet settles first, inside the same batch.
   */
  play(
    expectedPot: bigint,
    stake: bigint,
    prize: bigint,
    options?: LongShotPlayOptions,
  ): Promise<{ txHash: string; bet: bigint }>
  /** The game's settled bets, newest first, from its notes. */
  history(): Promise<LongShotPastBet[]>
  /** Settles the pending bet once its round is out. Anyone holding the link can. */
  settle(options?: LongShotSendOptions): Promise<LongShotResult>
  /**
   * Moves what this wallet's bet addresses hold back to the main account, in one batch of at most four bet addresses.
   * Returns the amount moved; 0n once none holds anything.
   */
  sweep(options?: LongShotSendOptions): Promise<bigint>
  /** Moves `amount` of the treasury to the main account, which must be the game's admin. Returns the tx hash. */
  withdrawTreasury(amount: bigint, options?: LongShotSendOptions): Promise<string>
}
