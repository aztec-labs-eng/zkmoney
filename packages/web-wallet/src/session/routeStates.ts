import type { WithdrawFlowEntry } from "@obsidion/wallet-features/engine/withdraw/withdrawStart"

/** The route state a navigation to `/withdraw` carries to open the flow at once. */
export interface WithdrawLocationState {
  withdraw: WithdrawFlowEntry
}
