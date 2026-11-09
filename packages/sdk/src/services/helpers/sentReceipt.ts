import type { TxReceipt } from "@aztec-labs/aztec.js/tx"

/** The receipt a mined send returned. Throws, naming the send `what`, when it has no tx hash. */
export function sentReceipt(sent: unknown, what: string): TxReceipt {
  const receipt = (sent as { receipt?: TxReceipt }).receipt
  if (!receipt?.txHash) throw new Error(`${what} returned no tx hash`)
  return receipt
}
