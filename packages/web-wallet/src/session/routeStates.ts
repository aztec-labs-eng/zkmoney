import type { WithdrawFlowEntry } from "@obsidion/wallet-features/withdrawEntry"

export interface WithdrawLocationState {
  withdraw: WithdrawFlowEntry
}

export interface WithdrawEntryState {
  entry: "pushed"
}

export interface SplitFormLocationState {
  split: { total?: string; note?: string }
}

export interface ReceiveLocationState {
  form: { amount: string; note: string; who: "contact" | "anyone" }
}

export interface SplitLocationState {
  unsent: readonly number[]
  created?: boolean
}
