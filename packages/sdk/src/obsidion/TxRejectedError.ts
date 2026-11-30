/**
 * The node refused a transaction when it was sent: it never entered the mempool, and never will.
 * The node's error stays its `cause`.
 */
export class TxRejectedError extends Error {
  override readonly name = "TxRejectedError"
  constructor(readonly txHash: string, override readonly cause: Error) {
    super(cause.message, { cause })
  }
}

/**
 * The node's `sendTx` error as a `TxRejectedError` when the node refused the transaction. The node
 * says so only in its message (`Invalid tx: <reason>`), which its JSON-RPC client keeps as the
 * thrown error's, so this is the one place that reads it.
 */
export function nodeRefusal(err: unknown, txHash: string): TxRejectedError | undefined {
  for (let e = err; e instanceof Error; e = e.cause)
    if (/Invalid tx:/.test(e.message)) return new TxRejectedError(txHash, err as Error)
  return undefined
}
