import {
  isTagPresentationPending,
  memoryStore,
  selectSipaDeposit,
  type ReadonlyStore,
  type Session,
  type SpotAsset,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { openDepositHandOutFlow } from "../deposit/depositHandOutFlow"
import {
  investDepositTransition,
  selectInvestDepositFunds,
  type InvestDepositEvent,
  type InvestDepositState,
} from "./investDeposit"

type DepositSession = Pick<
  Session,
  "identity" | "registrations" | "sipaAddresses" | "sipaDeposits"
> & {
  page: { platform: Pick<WalletPlatform, "telemetry" | "errors" | "now"> }
}

export interface InvestDepositFlow {
  state: ReadonlyStore<InvestDepositState>
  /** The sheet's address, once handed out. */
  handOut: Pick<ReturnType<typeof openDepositHandOutFlow>, "state">
  start(signal: AbortSignal): void
}

/**
 * An Invest deposit sheet's address and what it takes in: the account's deposit address, handed out
 * when the sheet shows, and `asset`'s funds its rail record names, held in one of `coins` or swept.
 * No address is derived while the account's name is still being claimed.
 */
export function openInvestDepositFlow(
  { identity, registrations, sipaAddresses, sipaDeposits, page }: DepositSession,
  asset: Pick<SpotAsset, "held">,
  coins: readonly string[],
): InvestDepositFlow {
  const state = memoryStore<InvestDepositState>({})
  const dispatch = (event: InvestDepositEvent) =>
    state.set(investDepositTransition(state.get(), event))
  const handOut = openDepositHandOutFlow(
    () => ({ sheetOpen: true }),
    () => {
      const { value } = identity.get()
      const claiming = isTagPresentationPending(registrations, value)
      return {
        handle: value?.handle,
        account: value?.address,
        addresses: (!claiming && sipaAddresses) || undefined,
      }
    },
    sipaDeposits.view,
    page.platform,
  )
  const watch = () => {
    const address = handOut.state.get().address?.address
    if (!address) return
    const record = selectSipaDeposit(sipaDeposits.view.get(), address)
    dispatch({ type: "seen", funds: selectInvestDepositFunds(record, asset, coins) })
  }
  return {
    state: state.readonly,
    handOut,
    start(signal: AbortSignal) {
      handOut.start(signal)
      void handOut.handOut()
      watch()
      const offs = [sipaDeposits.view.subscribe(watch), handOut.state.subscribe(watch)]
      signal.addEventListener("abort", () => {
        for (const off of offs) off()
      })
    },
  }
}
