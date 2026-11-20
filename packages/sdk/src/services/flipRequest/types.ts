import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Fr } from "@aztec-labs/aztec.js/fields"

/**
 * Double or nothing on a payment request. Each opted-in request has one never-deployed FlipRequest contract: its
 * address is a function of its class, keys derived from the request's id, and the request's terms. See
 * packages/contracts/doubler/contracts/flip_request/src/main.nr.
 */

/** What a request carries that names its flip. Everything else the flip commits to is a protocol constant. */
export interface FlipRequestLink {
  /** The request's id, a field: the flip's keys derive from it. */
  requestId: Fr
  /** The payee: heads pays them. */
  requester: AztecAddress
  token: AztecAddress
  /** What the request asks for, in base units. The payer escrows twice this. */
  amount: bigint
  /** The FlipRequest class the requester opened. */
  classId: Fr
}

/** The contract's `Terms` note: what the requester opted in to. */
export interface FlipRequestTerms {
  requester: AztecAddress
  token: AztecAddress
  amount: bigint
  drandGenesis: bigint
  settleDelay: bigint
}

/** Where a request's flip stands. `unopened`: the requester never opted the request in, so it cannot flip. */
export type FlipStatus = "unopened" | "open" | "pending" | "heads" | "tails"

/** A request's flip, read off its notes. */
export interface FlipRequestState {
  status: FlipStatus
  /** What the payer escrowed: twice the amount once a flip is placed, 0n before. */
  stake: bigint
  /** Whether this wallet escrowed it, from its own bet account; false without a signer. */
  mine: boolean
  /** The escrow's block and the round that decides it, once its block is found. Only while pending. */
  betBlock?: number
  betTimestamp?: number
  targetRound?: bigint
}

/** How a settle ended: heads paid the requester the whole escrow, tails refunded the payer. */
export interface FlipRequestResult {
  heads: boolean
  /** The escrow that moved: twice the request. */
  stake: bigint
}

/** Everything the flip screens need. Every method reads or writes the real chain; nothing is simulated. */
export interface FlipRequestClient {
  /** The flip's address, which the request derives. */
  readonly address: AztecAddress
  state(): Promise<FlipRequestState>
  /** Readies the escrow (its bet account registered, its approvals stored), so `flip` sends straight after the passkey. */
  prepare(): Promise<void>
  /**
   * Escrows twice the request from a fresh bet account funded from the main account, in one ClaimFPC-sponsored batch.
   * Refuses a request that did not opt in, or already flipped, before anything is signed.
   */
  flip(options?: FlipRequestPlayOptions): Promise<{ txHash: string }>
  /**
   * Settles the pending flip once its round is out: heads pays the requester, tails refunds the payer, straight to
   * this wallet's main account when it is the payer. Anyone holding the request can.
   */
  settle(options?: FlipRequestSendOptions): Promise<FlipRequestResult>
  /** Moves a refund someone else's settle left on this wallet's bet account home. Returns the amount moved. */
  sweep(options?: FlipRequestSendOptions): Promise<bigint>
}

/** What a send hands back before the chain decides: its operation, and the hash, saved before the node takes it. */
export interface FlipRequestSendOptions {
  operationId?: string
  onTxHash?: (txHash: string, tx: { expiresAtMs: number }) => Promise<void>
}

/** A flip's options: a send's, and a call once the passkey approves the escrow, before the proof begins. */
export interface FlipRequestPlayOptions extends FlipRequestSendOptions {
  onAuthorized?: () => void
}
