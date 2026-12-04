/** What the deposit screen shows, from its flow's state. */
import { formatUnits } from "viem"
import {
  holdArrival,
  permittedAccount,
  selectSipaDeposit,
  verifiedDepositLimit,
  verifiedReadiness,
  type DepositDisplayFacts,
  type QueryState,
  type RecordSet,
  type SipaDeposit,
  type UnresolvedSend,
  type UnresolvedSendState,
} from "@obsidion/front-core/headless"
import { formatDateLabel } from "../../dateLabels"
import { fmt } from "../../fmt"
import { usdFigureGrouped } from "../../limits/publicLimitWords"
import copy from "../../deposit/VerifiedDepositScreen/VerifiedDepositScreen.copy"
import type {
  AccountWait,
  DepositEntry,
  DepositScreenState,
  DepositSheet,
  WalletView,
} from "./depositScreenTransition"
import type { ShownAddress } from "../../sipa/depositTarget"
import type { VerifiedReady } from "./verifiedReady"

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
  s: Pick<DepositScreenState, "start" | "rail">,
  handle: string | undefined,
  claiming: boolean,
): ShownAddress | undefined {
  const heldBack = s.start?.address === "creating" || s.start?.address === "capped"
  return demoDepositAddress && s.rail === "main" && !heldBack && !claiming && handle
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

/** What the verified rail's sheet says of the address it shows: its limit and deadline. */
export interface VerifiedTerms {
  /** The most one deposit takes, raw units of the coin. */
  limit: bigint
  /** When the address stops taking deposits, Unix seconds; unset once it has. */
  deadline?: number
}

/**
 * The limit and deadline of `address` at `now`, ms. Without an address, or one that carries no
 * authorization, the limit is what the account's tier admits, `tierLimit`.
 */
export function selectVerifiedTerms(
  { records }: Pick<RecordSet<SipaDeposit>, "records">,
  address: string | undefined,
  tierLimit: bigint,
  now: number,
): VerifiedTerms {
  const record = address ? selectSipaDeposit({ records }, address) : undefined
  if (!record?.verified) return { limit: tierLimit }
  const readiness = verifiedReadiness(record, now)
  return {
    limit: verifiedDepositLimit(record.verified, tierLimit) ?? tierLimit,
    deadline: readiness.status === "ready" ? readiness.deadline : undefined,
  }
}

/** The most a deposit takes, as a `$` figure of a coin of `decimals`. */
export function selectVerifiedLimitFigure({ limit }: VerifiedTerms, decimals: number): string {
  return usdFigureGrouped(formatUnits(limit, decimals))
}

/** What the sheet says of the most a deposit takes and, while known, until when; `today` is any moment of today. */
export function selectVerifiedLimitLine(
  terms: VerifiedTerms,
  decimals: number,
  today: number,
): string {
  const limit = selectVerifiedLimitFigure(terms, decimals)
  return terms.deadline === undefined
    ? fmt(copy.limit, { limit })
    : fmt(copy.limitUntil, { limit, date: formatDateLabel(terms.deadline * 1000, today) })
}

/** Funds spotted over the limit cannot be swept; they are recovered. */
export function selectVerifiedProblem(
  funded: bigint | undefined,
  { limit }: VerifiedTerms,
): "limit" | undefined {
  return funded !== undefined && funded > limit ? "limit" : undefined
}

/** Why the sheet has no address yet; unset once one is ready. */
export function selectVerifiedWaiting(ready: VerifiedReady): string | undefined {
  return ready.kind === "ready" ? undefined : copy.waiting[ready.kind]
}
