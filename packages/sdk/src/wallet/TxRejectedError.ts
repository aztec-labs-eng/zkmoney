import {
  TX_ERROR_BLOCK_HEADER,
  TX_ERROR_EXISTING_NULLIFIER,
  TX_ERROR_INSUFFICIENT_FEE_PER_GAS,
  TX_ERROR_INVALID_EXPIRATION_TIMESTAMP,
} from "@aztec-labs/stdlib/tx"

/**
 * The node's reasons that a new proof of the same send can clear: the anchor block, the expiry,
 * the fee floor and the notes spent all move with the chain. Any other reason, such as an invalid
 * proof, a wrong chain id or a fee payer with too little balance, refuses every new proof too.
 */
const RETRYABLE: readonly string[] = [
  TX_ERROR_BLOCK_HEADER,
  TX_ERROR_EXISTING_NULLIFIER,
  TX_ERROR_INSUFFICIENT_FEE_PER_GAS,
  TX_ERROR_INVALID_EXPIRATION_TIMESTAMP,
]

const REFUSAL = /Invalid tx: (.*)/

/**
 * The node refused a transaction when it was sent: it never entered the mempool, and never will.
 * `reasons` are the node's, and `retryable` says a new proof can clear every one of them. The
 * node's error stays its `cause`.
 */
export class TxRejectedError extends Error {
  override readonly name = "TxRejectedError"
  readonly retryable: boolean
  constructor(
    readonly txHash: string,
    override readonly cause: Error,
    readonly reasons: readonly string[] = [],
  ) {
    super(cause.message, { cause })
    this.retryable =
      reasons.length > 0 &&
      reasons.every((reason) => RETRYABLE.some((retryable) => reason.startsWith(retryable)))
  }
}

/**
 * The node's `sendTx` error as a `TxRejectedError` when the node refused the transaction. The node
 * says so only in its message (`Invalid tx: <reason>, <reason>`), which its JSON-RPC client keeps
 * as the thrown error's, so this is the one place that reads it.
 */
export function nodeRefusal(err: unknown, txHash: string): TxRejectedError | undefined {
  for (let e = err; e instanceof Error; e = e.cause) {
    const refusal = REFUSAL.exec(e.message)
    if (refusal) return new TxRejectedError(txHash, err as Error, refusal[1]!.split(", "))
  }
  return undefined
}
