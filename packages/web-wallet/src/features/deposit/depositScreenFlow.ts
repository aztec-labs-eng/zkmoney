/** The deposit screen's held steps: wallet steps waiting on the wallet, and the router's start. */
import { memoryStore } from "@obsidion/front-core"
import type { Hex } from "viem"
import { permittedAccount } from "../../session/l1Wallet"
import type { SavedL1Wallet } from "../../session/savedL1Wallets"
import type { WalletKind } from "./DepositFlow/DepositFlow"

/** A step asked while disconnected; "pick" opens the deposit modal on the wallet that connects. */
export interface ConnectWait {
  kind: WalletKind | "pick"
  saved?: SavedL1Wallet
}

/** A step for a saved account the wallet has not granted yet. */
export interface AccountWait {
  kind: WalletKind
  saved: SavedL1Wallet
}

interface Held {
  connect?: ConnectWait
  account?: AccountWait
}

export interface WalletView {
  /** A fund step can go on: connected, or sending through the desktop launcher. */
  canFund: boolean
  account: string | null
  accounts: readonly Hex[]
  pickerOpen: boolean
}

export interface DepositScreenInputs extends WalletView {
  /** The location that carried `startDeposit` in its router state. */
  startKey?: string
  /** Opens the deposit modal at its first step and clears the router state. */
  openEntry: () => void
  /** Carries a step on with the wallet as it is now. */
  resume: (kind: WalletKind | "pick", saved?: SavedL1Wallet) => void
}

/**
 * What a held step does: `land` once the wallet has what it waits for, `drop` once the picker
 * closed without it, else `wait`. A picker closed without a wallet takes the step with it, so a
 * wallet connecting on its own later finds nothing waiting.
 */
export function walletWaitOutcome(
  held: Held,
  wallet: WalletView,
): { connect: "land" | "drop" | "wait"; account: "land" | "drop" | "wait" } {
  const { connect, account } = held
  return {
    connect: !connect
      ? "wait"
      : (connect.kind === "fund" ? wallet.canFund : !!wallet.account)
      ? "land"
      : wallet.pickerOpen
      ? "wait"
      : "drop",
    account: !account
      ? "wait"
      : permittedAccount(wallet.accounts, account.saved.address)
      ? "land"
      : !wallet.account && !wallet.pickerOpen
      ? "drop"
      : "wait",
  }
}

/**
 * The wallet is React state with no store of its own, so the view reports each render with
 * `observe` and the flow settles the held steps after that render, from its inputs.
 */
export function openDepositScreenFlow(live: () => DepositScreenInputs, seeded?: AccountWait) {
  const state = memoryStore<Held>({ account: seeded })
  let screen: AbortSignal | undefined
  let started: string | undefined
  let queued = false

  const settle = () => {
    queued = false
    if (!screen || screen.aborted) return
    const now = live()
    if (now.startKey !== undefined && now.startKey !== started) {
      started = now.startKey
      now.openEntry()
    }
    const held = state.get()
    const outcome = walletWaitOutcome(held, now)
    if (outcome.connect === "wait" && outcome.account === "wait") return
    state.set({
      connect: outcome.connect === "wait" ? held.connect : undefined,
      account: outcome.account === "wait" ? held.account : undefined,
    })
    if (outcome.connect === "land") now.resume(held.connect!.kind, held.connect!.saved)
    if (outcome.account === "land") now.resume(held.account!.kind, held.account!.saved)
  }
  const observe = () => {
    const { connect, account } = state.get()
    if (queued || !screen || (!connect && !account && live().startKey === started)) return
    queued = true
    queueMicrotask(settle)
  }

  return {
    state: state.readonly,
    observe,
    /** Holds `step` until the wallet the picker asks for connects. */
    awaitConnect: (step: ConnectWait) => state.set({ ...state.get(), connect: step }),
    /** Holds `step` until the wallet grants its saved account. */
    awaitAccount: (step: AccountWait) => state.set({ ...state.get(), account: step }),
    dropAccount: () => state.set({ ...state.get(), account: undefined }),
    start(signal: AbortSignal) {
      screen = signal
      observe()
    },
  }
}
