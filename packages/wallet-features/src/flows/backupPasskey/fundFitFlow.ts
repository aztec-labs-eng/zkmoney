import { bestEffort } from "@obsidion/core/errors"
import {
  memoryStore,
  type BalanceView,
  type ReadonlyStore,
  type Service,
} from "@obsidion/front-core/headless"

export interface FundFit {
  fits?: (amount: bigint) => boolean
  done: boolean
}

export function openFundFitFlow({
  deps,
  balances,
}: {
  deps: Pick<Service<{ fundable(): Promise<(amount: bigint) => boolean> }>, "ready">
  balances: ReadonlyStore<BalanceView>
}) {
  const state = memoryStore<FundFit>({ done: false })
  let latest = 0
  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      const read = async () => {
        const mine = ++latest
        const fits = await bestEffort(
          "balance.unread",
          deps.ready(signal).then((built) => built.fundable()),
        )
        if (mine !== latest || signal.aborted) return
        state.set(fits ? { fits, done: true } : { done: true })
      }
      let main = balances.get().main?.atomic
      const stop = balances.subscribe(() => {
        const next = balances.get().main?.atomic
        if (next === main) return
        main = next
        void read()
      })
      signal.addEventListener("abort", stop)
      void read()
    },
  }
}
