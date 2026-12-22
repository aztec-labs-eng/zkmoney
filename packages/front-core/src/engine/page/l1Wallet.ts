import type { Hex } from "viem"
import type { ReadonlyStore } from "../store/store"
import type { L1Clients } from "./page"

export const L1_RECEIPT_POLL_MS = 4_000

export interface L1WalletView {
  account: Hex | null
  accounts: Hex[]
  chainId: number | null
  walletName: string | null
  connecting: boolean
  pickerOpen: boolean
  reopen?: number
}

export interface ConnectedWallet {
  account: Hex
  chainId: number | null
  walletName: string | null
}

export interface L1Wallet {
  view: ReadonlyStore<L1WalletView>
  connectAnother(signal?: AbortSignal): Promise<ConnectedWallet | undefined>
  pickerSeen(open: boolean): void
  disconnect(): void
  switchNetwork(chainId: number): Promise<boolean>
  selectAccount(account: Hex): void
  switchAccount(prefer?: Hex): Promise<boolean>
  clients(chainId: number, from?: Hex): Promise<L1Clients>
}
