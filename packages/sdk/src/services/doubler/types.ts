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
  feeBps: bigint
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

export interface FlipResult {
  flip: bigint
  heads: boolean
  won: boolean
  /** What the bettor got back, 0n on a loss. */
  payout: bigint
}

/** Everything the doubler screens need. Every method reads or writes the real chain; nothing is simulated. */
export interface DoublerClient {
  game(): Promise<DoublerGame>
  config(): Promise<DoublerConfig>
  pending(): Promise<PendingFlip | undefined>
  /**
   * Bets `expectedPot` on heads (true) or tails from a fresh bet address funded from the main account, in one
   * ClaimFPC-sponsored batch where the token allows it.
   */
  play(heads: boolean, expectedPot: bigint): Promise<{ txHash: string; flip: bigint }>
  /** Settles the pending flip once its round is out. Anyone holding the link can. */
  settle(): Promise<FlipResult>
  /** Moves everything on this wallet's bet addresses back to the main account. Returns the amount moved. */
  sweep(): Promise<bigint>
}
