import {
  TX_ERROR_BLOCK_HEADER,
  TX_ERROR_EXISTING_NULLIFIER,
  TX_ERROR_INSUFFICIENT_FEE_PER_GAS,
  TX_ERROR_INVALID_EXPIRATION_TIMESTAMP,
} from "@aztec-labs/stdlib/tx"

const RETRYABLE: readonly string[] = [
  TX_ERROR_BLOCK_HEADER,
  TX_ERROR_EXISTING_NULLIFIER,
  TX_ERROR_INSUFFICIENT_FEE_PER_GAS,
  TX_ERROR_INVALID_EXPIRATION_TIMESTAMP,
]

const REFUSAL = /Invalid tx: (.*)/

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

export function nodeRefusal(err: unknown, txHash: string): TxRejectedError | undefined {
  for (let e = err; e instanceof Error; e = e.cause) {
    const refusal = REFUSAL.exec(e.message)
    if (refusal) return new TxRejectedError(txHash, err as Error, refusal[1]!.split(", "))
  }
  return undefined
}
