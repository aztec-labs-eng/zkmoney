/**
 * Verifier for incoming `AztecSendTransferContent` messages.
 *
 * The check: does the recipient's local PXE actually contain a confirmed
 * incoming transfer that matches what the sender is claiming (txHash, token,
 * amount). If not, the content is "unverified" and the rendering policy
 * hides it. This defends against a peer fabricating a fake payment bubble.
 *
 * The verifier is a pure function — the caller is responsible for supplying
 * the recipient's recent incoming transactions via `VerifierContext`.
 * Keeping PXE access out of this module makes the logic unit-testable in
 * Node and keeps the SDK environment-agnostic.
 *
 * The authoritative txHash anchor lives inside `content.offchainEvent.txHash`.
 * Messages with no `offchainEvent` cannot be verified (the offchain event is
 * what allows the recipient to consume and surface the transfer); the
 * verifier marks them `unverified` and the rendering policy hides them.
 */

import type { AztecSendTransferContent } from "./types.js"

/** Minimal shape the verifier needs from the PXE's transaction history. */
export interface VerifiableTransaction {
  /** Hex (`0x`-prefixed, case-insensitive) transaction hash. */
  txHash: string
  /** `"received"` from the recipient's perspective. */
  type: "received" | "sent"
  /** Token contract address (hex, `0x`-prefixed, case-insensitive). */
  tokenAddress: string
  /** Atomic amount as a decimal string (no fractional part). */
  amountAtomic: string
}

export interface VerifierContext {
  /** Recent incoming transactions visible to the recipient's PXE. */
  incomingTransactions: VerifiableTransaction[]
}

export type VerificationStatus = "verified" | "unverified" | "unknown"

export interface VerificationResult {
  status: VerificationStatus
  /** Present when status !== 'verified'. */
  reason?: string
}

/**
 * Verify the claim in `content` against the recipient's PXE transactions.
 */
export function verifyFundTransfer(
  content: AztecSendTransferContent,
  ctx: VerifierContext,
): VerificationResult {
  if (!content.offchainEvent) {
    return { status: "unverified", reason: "no offchain event in payload" }
  }

  const claimTxHash = content.offchainEvent.txHash.toLowerCase()
  const claimToken = content.token.toLowerCase()

  const tx = ctx.incomingTransactions.find(
    (t) => t.txHash.toLowerCase() === claimTxHash,
  )
  if (!tx) {
    return { status: "unverified", reason: "referenced tx not seen by local PXE" }
  }

  if (tx.type !== "received") {
    return { status: "unverified", reason: "referenced tx is not incoming" }
  }

  if (tx.tokenAddress.toLowerCase() !== claimToken) {
    return {
      status: "unverified",
      reason: `token mismatch — claim ${claimToken}, pxe ${tx.tokenAddress.toLowerCase()}`,
    }
  }

  if (tx.amountAtomic !== content.amount) {
    return {
      status: "unverified",
      reason: `amount mismatch — claim ${content.amount}, pxe ${tx.amountAtomic}`,
    }
  }

  return { status: "verified" }
}
