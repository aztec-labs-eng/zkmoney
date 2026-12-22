import type { Address } from "viem"

export interface WithdrawFlowEntry {
  recipient?: Address
  name?: string
  etherfi?: boolean
  startChainId?: number
  atAmount?: boolean
  pick?: boolean
  start?: "etherfi"
}
