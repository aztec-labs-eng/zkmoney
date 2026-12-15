/** Where a log sits on L1: chain order is by block, then by the log's index in its block. */
export interface L1LogPosition {
  blockNumber: bigint
  logIndex: number
}

/** Whether `log` comes before `at` in chain order. */
export const loggedBefore = (log: L1LogPosition, at: L1LogPosition) =>
  log.blockNumber < at.blockNumber ||
  (log.blockNumber === at.blockNumber && log.logIndex < at.logIndex)
