import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import type { L1Wallet } from "@obsidion/front-core/headless"

export interface ChangeWalletState {
  waiting: boolean
}

export type ChangeWalletEvent = { type: "asked" } | { type: "answered" }

export function changeWalletTransition(
  s: ChangeWalletState,
  e: ChangeWalletEvent,
): ChangeWalletState {
  switch (e.type) {
    case "asked":
      return s.waiting ? s : { waiting: true }
    case "answered":
      return s.waiting ? { waiting: false } : s
  }
}

export interface ChangeWalletInputs {
  l1: { switchAccount: () => Promise<boolean | void> }
  onPicked: (changed?: boolean) => void
}

export interface ChangeWalletFlow {
  state: ReadonlyStore<ChangeWalletState>
  start(signal: AbortSignal): void
  switchAccount(): Promise<void>
  connectAnother(): void
}

export function openChangeWalletFlow(
  { l1Wallet }: { l1Wallet: Pick<L1Wallet, "connectAnother"> },
  latest: () => ChangeWalletInputs,
): ChangeWalletFlow {
  const state = memoryStore<ChangeWalletState>({ waiting: false })
  const dispatch = (event: ChangeWalletEvent) =>
    state.set(changeWalletTransition(state.get(), event))
  let shown: AbortSignal | undefined
  return {
    state: state.readonly,
    start(signal) {
      shown = signal
    },
    async switchAccount() {
      dispatch({ type: "asked" })
      const switched = await latest().l1.switchAccount()
      if (shown?.aborted) return
      dispatch({ type: "answered" })
      if (switched !== false) latest().onPicked(true)
    },
    connectAnother() {
      void l1Wallet.connectAnother()
      latest().onPicked(true)
    },
  }
}
