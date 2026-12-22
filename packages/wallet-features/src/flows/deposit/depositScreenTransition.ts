import type { Hex } from "viem"
import {
  permittedAccount,
  type DepositTokenOption,
  type SavedL1Wallet,
  type UnresolvedSend,
} from "@obsidion/front-core/headless"
import type { DepositStart } from "../../deposit/depositStart"
import type { DepositIntent, WalletKind } from "../../deposit/depositStart"
import type { SentDeposit } from "../../deposit/sentDepositRecord"

export interface CarriedAmount {
  amount: string
  side: "from" | "to"
}

export interface ConnectWait {
  kind: WalletKind | "pick"
  saved?: SavedL1Wallet
}

export interface AccountWait {
  kind: WalletKind
  saved: SavedL1Wallet
}

export interface DepositWaits {
  connect?: ConnectWait
  account?: AccountWait
}

export interface DepositEntry {
  intent?: DepositIntent
  saved?: SavedL1Wallet
}

export type DepositSheet =
  | { kind: "address" }
  | { kind: "fund" }
  | { kind: "bridge" }
  | { kind: "sent"; deposit: SentDeposit; at: number }

export interface DepositScreenState {
  start?: DepositStart
  entry?: DepositEntry
  picking: "closed" | "privacy" | "coin"
  token: DepositTokenOption
  sheet?: DepositSheet
  copied: boolean
  awaiting: boolean
  sheetCoin?: string
  waits: DepositWaits
  carried?: CarriedAmount
  funded?: bigint
  lastReadAt?: number
  readError: boolean
  held?: UnresolvedSend
  holdError: boolean
  closedArrival?: string
}

export type DepositScreenEvent =
  | { type: "entry"; entry?: DepositEntry }
  | { type: "sender"; saved?: SavedL1Wallet }
  | { type: "picking"; step: DepositScreenState["picking"] }
  | { type: "token"; token: DepositTokenOption }
  | { type: "open"; sheet: DepositSheet }
  | { type: "shut"; kind: DepositSheet["kind"] }
  | { type: "close" }
  | { type: "awaiting"; on: boolean }
  | { type: "copied"; on: boolean }
  | { type: "coin"; symbol: string }
  | { type: "dropped" }
  | { type: "read" }
  | { type: "readFailed" }
  | { type: "funded"; amount: bigint }
  | { type: "carry"; amount: CarriedAmount }
  | { type: "awaitConnect"; wait: ConnectWait }
  | { type: "awaitAccount"; wait: AccountWait }
  | { type: "dropAccount" }
  | { type: "settled"; connect: boolean; account: boolean }
  | { type: "held"; send?: UnresolvedSend }
  | { type: "holdError"; on: boolean }
  | { type: "arrivalClosed"; address: string }

export function depositScreenStart(
  start: DepositStart | undefined,
  {
    picking,
    token,
    now,
  }: { picking: DepositScreenState["picking"]; token: DepositTokenOption; now: number },
): DepositScreenState {
  const sheet: DepositSheet | undefined = start?.sent
    ? { kind: "sent", deposit: start.sent, at: now }
    : start?.fund
    ? { kind: "fund" }
    : start?.address
    ? { kind: "address" }
    : start?.bridge
    ? { kind: "bridge" }
    : undefined
  const saved = start?.switching ? start.entry?.saved : undefined
  return {
    start,
    entry: start?.entry,
    picking,
    token,
    sheet,
    copied: false,
    awaiting: start?.address === "waiting" || start?.address === "read-error",
    sheetCoin: start?.address ? token.symbol : undefined,
    waits: { account: saved && { kind: "bridge", saved } },
    carried: start?.amount,
    funded: start?.funded,
    lastReadAt: start?.address === "waiting" ? now - 8_000 : undefined,
    readError: start?.address === "read-error",
    holdError: false,
  }
}

const unread = { lastReadAt: undefined }

export function depositScreenTransition(
  s: DepositScreenState,
  e: DepositScreenEvent,
): DepositScreenState {
  switch (e.type) {
    case "entry":
      return { ...s, entry: e.entry }
    case "sender":
      return s.entry ? { ...s, entry: { ...s.entry, saved: e.saved } } : s
    case "picking":
      return { ...s, picking: e.step }
    case "token":
      return { ...s, token: e.token }
    case "open":
      return { ...s, sheet: e.sheet }
    case "shut":
      return s.sheet?.kind === e.kind ? { ...s, sheet: undefined } : s
    case "close":
      return {
        ...s,
        start: undefined,
        sheet: undefined,
        entry: undefined,
        carried: undefined,
        waits: { ...s.waits, account: undefined },
      }
    case "awaiting":
      return s.awaiting === e.on && !s.copied ? s : { ...s, awaiting: e.on, copied: false }
    case "copied":
      return s.copied === e.on ? s : { ...s, copied: e.on }
    case "coin": {
      const opened = { ...s, sheet: { kind: "address" } as const }
      if (s.funded !== undefined) return opened
      const other = s.sheetCoin !== undefined && s.sheetCoin !== e.symbol
      return { ...opened, sheetCoin: e.symbol, ...(other && { awaiting: false, ...unread }) }
    }
    case "dropped":
      return {
        ...s,
        sheet: s.sheet?.kind === "address" ? undefined : s.sheet,
        awaiting: false,
        ...unread,
      }
    case "read":
      return s.readError ? { ...s, readError: false } : s
    case "readFailed":
      return { ...s, readError: true }
    case "funded":
      return s.funded === undefined ? { ...s, funded: e.amount } : s
    case "carry": {
      const held = s.carried
      return held?.amount === e.amount.amount && held.side === e.amount.side
        ? s
        : { ...s, carried: e.amount }
    }
    case "awaitConnect":
      return { ...s, waits: { ...s.waits, connect: e.wait } }
    case "awaitAccount":
      return { ...s, waits: { ...s.waits, account: e.wait } }
    case "dropAccount":
      return s.waits.account ? { ...s, waits: { ...s.waits, account: undefined } } : s
    case "settled":
      if (!e.connect && !e.account) return s
      return {
        ...s,
        waits: {
          connect: e.connect ? undefined : s.waits.connect,
          account: e.account ? undefined : s.waits.account,
        },
      }
    case "held":
      return { ...s, held: e.send }
    case "holdError":
      return s.holdError === e.on ? s : { ...s, holdError: e.on }
    case "arrivalClosed":
      return { ...s, closedArrival: e.address }
  }
}

export interface WalletView {
  canFund: boolean
  account: string | null
  accounts: readonly Hex[]
  pickerOpen: boolean
}

export function walletWaitOutcome(
  waits: DepositWaits,
  wallet: WalletView,
): { connect: "land" | "drop" | "wait"; account: "land" | "drop" | "wait" } {
  const { connect, account } = waits
  const connected = connect && (connect.kind === "fund" ? wallet.canFund : !!wallet.account)
  return {
    connect: !connected ? "wait" : wallet.pickerOpen ? "land" : "drop",
    account: !account
      ? "wait"
      : permittedAccount(wallet.accounts, account.saved.address)
      ? "land"
      : !wallet.account && !wallet.pickerOpen
      ? "drop"
      : "wait",
  }
}
