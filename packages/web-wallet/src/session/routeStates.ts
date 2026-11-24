import type { WithdrawFlowEntry } from "../features/withdraw/WithdrawFlow/withdrawStart"

/** The route state a navigation to `/withdraw` carries to open the flow at once. */
export interface WithdrawLocationState {
  withdraw: WithdrawFlowEntry
}
