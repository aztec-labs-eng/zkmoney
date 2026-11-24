/** The page's connected L1 wallet: what it shows and the commands that change it. */
import type { Hex } from "viem"
import type { ReadonlyStore } from "../store/store"
import type { L1Clients } from "./page"

/** A live L1 receipt wait's interval. viem keeps its own timer, which no pace wake reaches. */
export const L1_RECEIPT_POLL_MS = 4_000

/** What the page knows of the connected L1 wallet. */
export interface L1WalletView {
  /** The account deposits send from: the app's pick, not the wallet's. */
  account: Hex | null
  /** Every account the wallet has permitted for this origin. */
  accounts: Hex[]
  chainId: number | null
  /** Connector name for display ("Deposit from Rainbow"). */
  walletName: string | null
  connecting: boolean
  /** A `connectAnother` dropped the wallet and is opening the connect picker. */
  reopening: boolean
}

/** The wallet a `connectAnother` connected. */
export interface ConnectedWallet {
  account: Hex
  chainId: number | null
  walletName: string | null
}

/** The page's connected L1 wallet: a live Store and the commands that change it. */
export interface L1Wallet {
  view: ReadonlyStore<L1WalletView>
  /**
   * Drops the connected wallet and awaits `open`, the connect picker's opener. Resolves with the
   * next wallet that connects while `pickerOpen()` (the latest render's picker, or the connect it
   * started); undefined when one connects with the picker closed, a later `connectAnother`
   * replaced this one, or `signal` aborted.
   */
  connectAnother(
    open: () => void | Promise<void>,
    pickerOpen: () => boolean,
    signal?: AbortSignal,
  ): Promise<ConnectedWallet | undefined>
  /** Drops the wagmi session. The wallet itself stays permitted until the user revokes it. */
  disconnect(): void
  /** Switches the wallet to `chainId` (the connector adds it when missing); true once switched. */
  switchNetwork(chainId: number): Promise<boolean>
  /** Sends from `account`, held until the wallet switches its active account. */
  selectAccount(account: Hex): void
  /**
   * Re-opens the wallet's permission picker to grant more accounts, then sends from `prefer` when
   * granted, else from the first permitted account. False when the wallet refused.
   */
  switchAccount(prefer?: Hex): Promise<boolean>
  /** A signing client over the connected wallet, sending from `from` when it is still permitted. */
  clients(chainId: number, from?: Hex): Promise<L1Clients>
}
