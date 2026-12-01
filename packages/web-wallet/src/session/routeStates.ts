import type { WithdrawFlowEntry } from "@obsidion/wallet-features/withdrawEntry"

/** The route state a navigation to `/withdraw` carries to open the flow at once. */
export interface WithdrawLocationState {
  withdraw: WithdrawFlowEntry
}

/** The route state a navigation to `/splits/new` carries: the bill Receive had typed. */
export interface SplitFormLocationState {
  split: { total?: string; note?: string }
}

/** The route state a new split's page opens with: the tagged shares whose request wasn't sent. */
export interface SplitLocationState {
  unsent: readonly number[]
}
