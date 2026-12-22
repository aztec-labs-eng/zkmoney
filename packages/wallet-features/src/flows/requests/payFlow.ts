import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import type { PayStart } from "../../requests/payStart"
import { payStart, payTransition, type PayEvent, type PayState } from "./payTransition"
import type { L1Wallet } from "@obsidion/front-core/headless"

export interface PayInputs {
  over: boolean
  canFund: boolean
  connected: boolean
}

export interface PayFlow {
  state: ReadonlyStore<PayState>
  start(signal: AbortSignal): void
  dispatch(event: PayEvent): void
  pay(sheet: "fund" | "bridge"): Promise<void>
  origin(onL1: boolean): "kept" | "closed"
}

export function openPayFlow(
  deps: { l1Wallet: Pick<L1Wallet, "connectAnother">; start?: PayStart },
  latest: () => PayInputs,
): PayFlow {
  const state = memoryStore<PayState>(payStart(deps.start))
  const dispatch = (event: PayEvent) => state.set(payTransition(state.get(), event))
  let ended: AbortSignal | undefined
  let attempts = 0
  return {
    start(signal) {
      ended = signal
    },
    state: state.readonly,
    dispatch,
    async pay(sheet) {
      const { over, canFund, connected } = latest()
      if (over) return
      if (sheet === "fund" ? canFund : connected) return dispatch({ type: "open", sheet })
      const id = ++attempts
      dispatch({ type: "connecting", sheet })
      const wallet = await deps.l1Wallet.connectAnother(ended)
      if (ended?.aborted || id !== attempts) return
      dispatch({ type: "connected", wallet: !!wallet, over: latest().over })
    },
    origin(onL1) {
      const before = state.get().sheet
      dispatch({ type: "origin", onL1 })
      return state.get().sheet === before ? "kept" : "closed"
    },
  }
}
