import {
  holdArrival,
  permittedAccount,
  type DepositDisplayFacts,
  type QueryState,
  type SipaDeposit,
  type UnresolvedSend,
  type UnresolvedSendState,
} from "@obsidion/front-core/headless"
import type {
  AccountWait,
  DepositScreenState,
  DepositSheet,
  WalletView,
} from "./depositScreenTransition"
import type { ShownAddress } from "../../sipa/depositTarget"

export type EntrySheet = DepositSheet | { kind: "switch"; wait: AccountWait }

export function selectSwitch(
  s: DepositScreenState,
  wallet: Pick<WalletView, "account" | "accounts">,
): AccountWait | undefined {
  const wait = s.waits.account
  return wait && wallet.account && !permittedAccount(wallet.accounts, wait.saved.address)
    ? wait
    : undefined
}

export function selectEntrySheet(
  s: DepositScreenState,
  wallet: Pick<WalletView, "account" | "accounts">,
): EntrySheet | undefined {
  if (s.sheet?.kind === "sent") return s.sheet
  const wait = selectSwitch(s, wallet)
  return wait ? { kind: "switch", wait } : s.sheet
}

export function selectDepositHold(
  s: Pick<DepositScreenState, "held" | "closedArrival">,
  saved: UnresolvedSendState,
  records: readonly SipaDeposit[],
): { hold: UnresolvedSendState; unresolved?: UnresolvedSend; arrived?: SipaDeposit } {
  const unresolved = saved.status === "held" ? saved.send : s.held
  const arrived = holdArrival(unresolved, records)
  const hold: UnresolvedSendState = arrived
    ? { status: "none" }
    : unresolved
    ? { status: "held", send: unresolved }
    : saved
  return {
    hold,
    unresolved,
    arrived: arrived && arrived.sipaAddress !== s.closedArrival ? arrived : undefined,
  }
}

export function selectDemoAddress(
  demoDepositAddress: ((tag: string) => ShownAddress) | undefined,
  s: Pick<DepositScreenState, "start">,
  handle: string | undefined,
  claiming: boolean,
): ShownAddress | undefined {
  const heldBack = s.start?.address === "creating" || s.start?.address === "capped"
  return demoDepositAddress && !heldBack && !claiming && handle
    ? demoDepositAddress(handle)
    : undefined
}

export const selectPoolRead = (
  s: Pick<DepositScreenState, "sheet" | "start">,
  handOut: { capped: boolean; failed: boolean },
  shown: ShownAddress | undefined,
  busy: boolean,
  hold: UnresolvedSendState,
): boolean =>
  !shown &&
  !handOut.capped &&
  s.start?.address !== "capped" &&
  !handOut.failed &&
  !busy &&
  s.sheet?.kind !== "sent" &&
  hold.status === "none"

export function selectQuote(s: QueryState<DepositDisplayFacts>): {
  facts?: DepositDisplayFacts
  pending: boolean
  failed: boolean
} {
  if (s.refreshing || s.status === "pending") return { pending: true, failed: false }
  if (s.status === "failed" || s.error !== undefined) return { pending: false, failed: true }
  return { facts: s.value, pending: false, failed: false }
}
