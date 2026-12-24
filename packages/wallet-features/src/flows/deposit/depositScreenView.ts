/** What the deposit screen shows, from its flow's state. */
import { formatUnits } from "viem"
import {
  holdArrival,
  permittedAccount,
  selectSipaDeposit,
  verifiedTakesUntil,
  type DepositDisplayFacts,
  type DepositQuoteRail,
  type QueryState,
  type RecordSet,
  type SipaDeposit,
  type UnresolvedSend,
  type UnresolvedSendState,
} from "@obsidion/front-core/headless"
import sheetCopy from "../../deposit/DepositAddressSheet/DepositAddressSheet.copy"
import { fmt } from "../../fmt"
import { formatPublicLimit } from "../../limits/publicLimitWords"
import { recordRail, takesDeposits, type DepositRail } from "./depositRail"
import type {
  AccountWait,
  DepositEntry,
  DepositScreenState,
  DepositSheet,
  WalletView,
} from "./depositScreenTransition"
import type { ShownAddress } from "../../sipa/depositTarget"

/** The sheet the deposit modal shows over its own steps. */
export type EntrySheet = DepositSheet | { kind: "switch"; wait: AccountWait }

/** The account step the wallet has not granted yet, over the sheet it was asked from. */
export function selectSwitch(
  s: DepositScreenState,
  wallet: Pick<WalletView, "account" | "accounts">,
): AccountWait | undefined {
  const wait = s.waits.account
  // Granted, the held step carries on; showing it for that render remounts the sheet under it.
  return wait && wallet.account && !permittedAccount(wallet.accounts, wait.saved.address)
    ? wait
    : undefined
}

/** The sheet on top of the deposit modal: a sent deposit, then the account switch, then the rest. */
export function selectEntrySheet(
  s: DepositScreenState,
  wallet: Pick<WalletView, "account" | "accounts">,
): EntrySheet | undefined {
  if (s.sheet?.kind === "sent") return s.sheet
  const wait = selectSwitch(s, wallet)
  return wait ? { kind: "switch", wait } : s.sheet
}

/**
 * Whether a send that may still land holds new funding: the saved hold, else the one reported on
 * this page. Funds reaching its address end it, and its deposit shows until the user closes it.
 */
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

/** A demo page's fixture address for the account's name, while the start holds no address back. */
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

/**
 * Whether the screen reads the pool for an address nobody was shown: nothing shows, none was
 * refused or failed, and no user flow or send that may still land holds new funding. The coin row
 * derives a fresh one. While a sent deposit's detail is open, the next address waits for the user
 * to come back to the sheet.
 */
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

/**
 * What the screen shows of its quote. A read on its way shows as pending, over a failure too, and a
 * failed read shows as failed even when an older quote is kept: nothing is funded on a fee that may
 * be out of date.
 */
export function selectQuote(s: QueryState<DepositDisplayFacts>): {
  facts?: DepositDisplayFacts
  pending: boolean
  failed: boolean
} {
  if (s.refreshing || s.status === "pending") return { pending: true, failed: false }
  if (s.status === "failed" || s.error !== undefined) return { pending: false, failed: true }
  return { facts: s.value, pending: false, failed: false }
}

/** The deposit modal: the one opened, else the router's start not acted on yet. */
export const selectEntry = (
  s: Pick<DepositScreenState, "entry" | "startHandled">,
  startKey: string | undefined,
): DepositEntry | undefined =>
  s.entry ?? (startKey !== undefined && startKey !== s.startHandled ? {} : undefined)

/** Whether the screen's `address` takes deposits at `now`, ms (`takesDeposits`). */
export const selectAddressTakesDeposits = (
  records: Pick<RecordSet<SipaDeposit>, "records">,
  address: string,
  now: number,
): boolean => takesDeposits(selectSipaDeposit(records, address), now)

/** The rail the screen's quote is for: the shown address's, else the one it will hand out on. */
export function selectQuoteRail(
  records: Pick<RecordSet<SipaDeposit>, "records">,
  shown: string | undefined,
  rail: DepositRail,
): DepositQuoteRail {
  if (shown) return recordRail(selectSipaDeposit(records, shown))
  return rail.kind === "verified" ? "verified" : "plain"
}

/**
 * Whether the limit to show is still unread: the rail is not chosen yet, or it is the verified one,
 * whose `ceiling` has not been read. The published limit would be wrong for either.
 */
export const selectLimitPending = (
  rail: DepositRail,
  quoteRail: DepositQuoteRail,
  ceiling: bigint | undefined,
): boolean => rail.kind === "unknown" || (quoteRail === "verified" && ceiling === undefined)

/**
 * Whether `recipient` takes deposits at `now`, ms, on the rail a funding was priced on: a hand-out
 * made meanwhile may be on the other rail, whose fee and ceiling differ.
 */
export const selectRecipientTakes = (
  records: Pick<RecordSet<SipaDeposit>, "records">,
  recipient: string,
  rail: DepositQuoteRail,
  now: number,
): boolean => {
  const record = selectSipaDeposit(records, recipient)
  return recordRail(record) === rail && takesDeposits(record, now)
}

/** What the sheet says while the verified rail prepares its address; unset otherwise. */
export const selectVerifiedWaiting = (rail: DepositRail): string | undefined =>
  rail.kind === "verified" && rail.ready.kind !== "ready" ? sheetCopy.verified.waiting : undefined

/**
 * What the sheet says of verified `address` at `now`, ms. While it takes deposits: the most one
 * credits, its `ceiling` in base units of a coin of `decimals`, and the last moment it takes them
 * (`verifiedTakesUntil`), which `formatDate` words from Unix seconds. Once it stops: that it has.
 * Unset for an address that is not verified, and while its ceiling is unread.
 */
export function selectVerifiedLimitLine(
  records: Pick<RecordSet<SipaDeposit>, "records">,
  address: string,
  ceiling: { atomic: bigint; decimals: number } | undefined,
  now: number,
  formatDate: (seconds: number) => string,
): string | undefined {
  const record = selectSipaDeposit(records, address)
  if (!record?.verified) return undefined
  const until = verifiedTakesUntil(record, now)
  if (until === undefined) return sheetCopy.verified.lapsed
  if (!ceiling) return undefined
  const limit = formatPublicLimit(formatUnits(ceiling.atomic, ceiling.decimals))
  return fmt(sheetCopy.verified.limitUntil, { limit, date: formatDate(until) })
}
