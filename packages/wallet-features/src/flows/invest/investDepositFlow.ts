import type { Address } from "viem"
import {
  isTagPresentationPending,
  memoryStore,
  selectSipaDeposit,
  type L1Balances,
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
  page: { platform: Pick<WalletPlatform, "telemetry" | "errors" | "now">; l1Balance: L1Balances }
}

export interface InvestDepositFlow {
  state: ReadonlyStore<InvestDepositState>
  /** What the address holds now of the coins, in the asset's base units; 0 until read. */
  held: ReadonlyStore<bigint>
  /** The sheet's address, once handed out. */
  handOut: Pick<ReturnType<typeof openDepositHandOutFlow>, "state">
  start(signal: AbortSignal): void
}

/**
 * An Invest deposit sheet's address and what it takes in: the account's deposit address, handed out
 * when the sheet shows, what it holds of `coins`, read on Ethereum, and the sweeps of `asset` its
 * rail record names. The address is shared with Main, so only the coins' own balances count.
 * No address is derived while the account's name is still being claimed.
 */
export function openInvestDepositFlow(
  { identity, registrations, sipaAddresses, sipaDeposits, page }: DepositSession,
  asset: Pick<SpotAsset, "held">,
  coins: readonly string[],
): InvestDepositFlow {
  const state = memoryStore<InvestDepositState>({})
  const held = memoryStore(0n)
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
  let read: { address: string; entries: ReturnType<L1Balances>[]; offs: (() => void)[] } | undefined
  const drop = () => {
    for (const off of read?.offs ?? []) off()
    read = undefined
  }
  const watch = () => {
    const address = handOut.state.get().address?.address
    if (!address) return
    if (read?.address !== address) {
      drop()
      const distinct = [...new Set(coins.map((coin) => coin.toLowerCase()))]
      const entries = distinct.map((coin) => page.l1Balance(address as Address, coin as Address))
      read = { address, entries, offs: entries.map((entry) => entry.subscribe(watch)) }
    }
    held.set(
      read.entries.reduce((sum, entry) => {
        const balance = entry.get()
        return sum + (balance.status === "ready" ? balance.value.raw : 0n)
      }, 0n),
    )
    const record = selectSipaDeposit(sipaDeposits.view.get(), address)
    dispatch({ type: "seen", funds: selectInvestDepositFunds(record, asset, held.get()) })
  }
  return {
    state: state.readonly,
    held: held.readonly,
    handOut,
    start(signal: AbortSignal) {
      handOut.start(signal)
      void handOut.handOut()
      watch()
      const offs = [sipaDeposits.view.subscribe(watch), handOut.state.subscribe(watch)]
      signal.addEventListener("abort", () => {
        for (const off of offs) off()
        drop()
      })
    },
  }
}
