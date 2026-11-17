import type { WithdrawFlowEntry } from "@obsidion/front-core"

/** The route state a navigation to `/withdraw` carries to open the flow at once. */
export interface WithdrawLocationState {
  withdraw: WithdrawFlowEntry
}
