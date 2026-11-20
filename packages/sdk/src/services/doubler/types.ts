import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Fr } from "@aztec-labs/aztec.js/fields"

/**
 * The doubler is one never-deployed contract: its address is a function of its class and keys derived from the
 * link's secret, and its state is a private note anyone holding the link can read. See
 * packages/contracts/doubler/contracts/doubler_contract/src/main.nr.
 */

/** What a doubler link carries. A short link carries only `seed`; the rest comes from its locator payload. */
export interface DoublerLink {
  secret: Fr
  classId: Fr
  chainId: number
  rollupVersion: number
  seed?: Uint8Array
}

/** The contract's `Config` note. */
export interface DoublerConfig {
  token: AztecAddress
  admin: AztecAddress
  seed: bigint
  drandGenesis: bigint
  settleDelay: bigint
}

/** The contract's `Game` note. stake === 0n means no flip is pending. */
export interface DoublerGame {
  pot: bigint
  treasury: bigint
  openedAt: bigint
  stake: bigint
  heads: boolean
  /** The pending flip's bet address, or zero. Never a main account. */
  player: AztecAddress
  flips: bigint
  /** Who holds the pot and alone can withdraw it: the bet address that won it, or zero while the treasury does. */
  holder: AztecAddress
}

/** The pending flip, with the block that holds it once found. */
export interface PendingFlip {
  flip: bigint
  stake: bigint
  heads: boolean
  /** Unset until the bet's block is found on chain. */
  betBlock?: number
  betTimestamp?: number
  /** The first drand round at least settleDelay after betTimestamp. */
  targetRound?: bigint
  /** Whether this wallet placed it, from one of its own bet addresses. */
  mine: boolean
}

/** drand evmnet's BLS signature on G1 for one round, uncompressed (x ‖ y, 64 bytes). */
export interface DrandBeacon {
  round: bigint
  signature: Uint8Array
}

/** The arguments `settle` takes after `bet_block`. Limbs are noir-bignum's 120-bit u128 limbs. */
export interface SettleWitness {
  round: bigint
  sigX: [bigint, bigint, bigint]
  sigY: [bigint, bigint, bigint]
  /** [6][2][3]: the Fp12 residue witness c and its inverse. */
  c: bigint[][][]
  cInv: bigint[][][]
  sIdx: number
}

/** A settled flip of a game, read off the game's own notes. */
export interface DoublerPastFlip {
  flip: bigint
  /** The side the player called. */
  heads: boolean
  stake: bigint
  won: boolean
  /** The pot its settle left, doubled either way: the player's after a win. */
  potAfter: bigint
  /** Whether this wallet placed it, from one of its own bet addresses; false without a signer. */
  mine: boolean
}

export interface FlipResult {
  flip: bigint
  heads: boolean
  won: boolean
  /** The pot after the flip, doubled either way: the bettor's to withdraw after a win. */
  pot: bigint
}

/**
 * What a send hands back before the chain decides: the operation it belongs to, and the hash, saved before the node
 * receives the transaction.
 */
export interface DoublerSendOptions {
  operationId?: string
  onTxHash?: (txHash: string, tx: { expiresAtMs: number }) => Promise<void>
}

/** A play's options: a send's, and a call once the passkey approves the funding, before the proof begins. */
export interface DoublerPlayOptions extends DoublerSendOptions {
  onAuthorized?: () => void
}

/** A new game's terms: its first pot, and the treasury that seeds it and every pot after a withdrawal. */
export interface DoublerGameParams {
  /** The pot every round opens with, paid from the treasury. */
  seed: bigint
  /** What the creator moves into the game from the main account. */
  treasury: bigint
}

/** A game this wallet opened: its link and the short-link fragment that shares it. */
export interface CreatedDoublerGame {
  link: DoublerLink
  /** The game's address, which the link derives. */
  game: AztecAddress
  shortFragment: string
}

/** Everything the doubler screens need. Every method reads or writes the real chain; nothing is simulated. */
export interface DoublerClient {
  game(): Promise<DoublerGame>
  config(): Promise<DoublerConfig>
  pending(): Promise<PendingFlip | undefined>
  /**
   * Readies both sides of a bet on `expectedPot` (the pot the next `play` stakes), so `play` sends straight after
   * the passkey. Call it as soon as the pot is known; `play` prepares the side it needs when this has not run.
   */
  prepare(expectedPot: bigint): Promise<void>
  /**
   * Bets `expectedPot` on heads (true) or tails from a fresh bet address funded from the main account, in one
   * ClaimFPC-sponsored batch where the token allows it.
   */
  play(
    heads: boolean,
    expectedPot: bigint,
    options?: DoublerPlayOptions,
  ): Promise<{ txHash: string; flip: bigint }>
  /**
   * The game's settled flips, newest first, from its notes: anyone holding the link can read them, and nothing is
   * simulated.
   */
  history(): Promise<DoublerPastFlip[]>
  /** Settles the pending flip once its round is out. Anyone holding the link can. */
  settle(options?: DoublerSendOptions): Promise<FlipResult>
  /** Whether one of this wallet's bet addresses won the pot and holds it now; false without a signer. */
  holding(): Promise<boolean>
  /**
   * Withdraws the whole pot to the main account: one this wallet won, or the treasury's when this wallet is the admin.
   * The treasury then seeds a new pot. Refuses while a flip is pending. Returns the tx hash.
   */
  withdrawPot(options?: DoublerSendOptions): Promise<string>
  /**
   * Moves `amount` of the treasury to the main account, which must be the game's admin. Refuses an amount of 0 or
   * above the treasury before anything is signed. Returns the tx hash.
   */
  withdrawTreasury(amount: bigint, options?: DoublerSendOptions): Promise<string>
}
