import {
  isTagPresentationPending,
  memoryStore,
  selectSipaDeposit,
  type ReadonlyStore,
  type Session,
  type SpotAsset,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { openDepositHandOutFlow } from "./depositHandOutFlow"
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
 * No address is derived while the account's name is still being claimed. It reports each address
 * it shows once, and the first funds it sees.
 */
export function openInvestDepositFlow(
  { identity, registrations, sipaAddresses, sipaDeposits, page }: DepositSession,
  asset: Pick<SpotAsset, "id" | "held">,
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
  const { telemetry } = page.platform
  const shown = new Set<string>()
  const watch = () => {
    const handed = handOut.state.get().address
    if (!handed) return
    const { address, source } = handed
    if (!shown.has(address)) {
      shown.add(address)
      telemetry.event("deposit_address_shown", { address_source: source, asset: asset.id })
    }
    const record = selectSipaDeposit(sipaDeposits.view.get(), address)
    const unfunded = state.get().funded === undefined
    dispatch({ type: "seen", funds: selectInvestDepositFunds(record, asset, coins) })
    if (unfunded && state.get().funded !== undefined)
      telemetry.event("deposit_funded", { funding: "external", asset: asset.id })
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
