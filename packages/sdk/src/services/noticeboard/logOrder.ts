import type { LogResult } from "@aztec-labs/stdlib/logs"

/** Sorts logs as the chain has them, oldest first. */
export const logOrder = (a: LogResult, b: LogResult): number =>
  Number(a.blockNumber) - Number(b.blockNumber) ||
  a.txIndexWithinBlock - b.txIndexWithinBlock ||
  a.logIndexWithinTx - b.logIndexWithinTx
