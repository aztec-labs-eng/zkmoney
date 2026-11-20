// Main's figure over the account's balance Store.
import {
  balanceScope,
  createBalances,
  memoryStore,
  type BalanceStore,
  type BalanceView,
  type Milestones,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"

/** Where the transfer scan stores Main's reads, and the figure front-core makes of them. */
export function mainFigure(
  store: Pick<BalanceStore, "view">,
  of: { network: string; completeAddress: string; mainAddress: string },
  sync: Milestones["sync"],
  now: () => number,
): { scope: string; view: ReadonlyStore<BalanceView> } {
  const { view } = createBalances(
    store.view,
    {
      network: of.network,
      account: memoryStore({ loaded: true, value: { completeAddress: of.completeAddress } })
        .readonly,
      activeToken: memoryStore<string | null>(of.mainAddress).readonly,
    },
    sync,
    now,
  )
  return { scope: balanceScope(of.network, of.completeAddress), view }
}
