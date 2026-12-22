export interface L1LogPosition {
  blockNumber: bigint
  logIndex: number
}

export const loggedBefore = (log: L1LogPosition, at: L1LogPosition) =>
  log.blockNumber < at.blockNumber ||
  (log.blockNumber === at.blockNumber && log.logIndex < at.logIndex)
