import type { WithdrawFlowEntry } from "@obsidion/wallet-features/withdrawEntry"

/** The route state a navigation to `/withdraw` carries to open the flow at once. */
export interface WithdrawLocationState {
  withdraw: WithdrawFlowEntry
}

/** The route state on a `/withdraw/<entry>` route a landing card pushed, which closing the flow leaves. */
export interface WithdrawEntryState {
  entry: "pushed"
}

/** The route state a navigation to `/splits/new` carries: the bill Receive had typed. */
export interface SplitFormLocationState {
  split: { total?: string; note?: string }
}

/** The route state Receive leaves on its own entry when it opens Other ways to pay, to show again on Back. */
export interface ReceiveLocationState {
  form: { amount: string; note: string; who: "contact" | "anyone" }
}

/** The route state a new split's page opens with: the tagged shares whose request wasn't sent. */
export interface SplitLocationState {
  unsent: readonly number[]
  /** The form just created the split, so Back leaves for Requests rather than the form's opener. */
  created?: boolean
}
