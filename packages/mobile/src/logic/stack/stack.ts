import { stillRunning, type EnginePayment } from "../payment/payment.ts"
import type { WayIn } from "../wayIn/wayIn.ts"

/** The app's pages: each tab's own, and the pages that open over a tab's page. */
export type Tab =
  | BarTab
  | "activity"
  | "request"
  | "addFunds"
  | "deposit"
  | "send"
  | "ask"
  | "withdraw"
  | "contacts"
  | "requests"
  | "settings"
  | "notifications"

/**
 * The tab bar's tabs. Each holds a stack of pages, its own page at the bottom. Every other page,
 * Activity included, opens over the tab it was opened from. Savings shows while the page says so.
 */
export type BarTab = "accounts" | "wallet" | "savings"

/** Whether `tab` is one of the tab bar's, whose page has no page under it. */
export const isBarTab = (tab: Tab): tab is BarTab =>
  tab === "accounts" || tab === "wallet" || tab === "savings"

/** The tab bar's tabs in its order: Savings last, while it shows. */
export const barTabs = (savings: boolean): readonly BarTab[] =>
  savings ? ["accounts", "wallet", "savings"] : ["accounts", "wallet"]

/**
 * The tab the app opens on: Accounts, or Wallet while the way in, which draws on Wallet, still
 * runs, or while Wallet carries a payment that has not ended. `landed` takes Wallet to Accounts
 * once the way in ends.
 */
export const openingTab = ({ stage }: Pick<WayIn, "stage">, payment?: EnginePayment): BarTab =>
  stage === "done" && !stillRunning(payment) ? "accounts" : "wallet"

/**
 * Where the app goes as the way in ends with the account's first balance: Wallet's own page, where
 * the way in drew, turns to Accounts. Wallet stays while a page or a sheet the person opened is
 * over it, and while the account signs out, whose page still shows the account until it reloads.
 * It also stays while Wallet carries a payment that has not ended, such as one an earlier page left
 * as the app closed, so Wallet shows how it goes.
 */
export function landed(where: Where, { sheet, signingOut }: Holds, payment?: EnginePayment): Where {
  if (where.tab !== "wallet" || where.person || sheet || signingOut || stillRunning(payment))
    return where
  return { ...where, bar: "accounts", tab: "accounts" }
}

/**
 * The page someone's chat opens over once a request reached them, where the chat confirms it. From
 * Request money it is the tab's own page, so back leaves the chat for that page and not for the picker.
 * From anywhere else, such as the search, the chat opens over the page that was open.
 */
export const askedOver = ({ bar, tab }: Pick<Where, "bar" | "tab">): Tab =>
  tab === "ask" ? bar : tab

/** A page that Contacts opens over. Requests opens over Contacts alone. */
export type Opener = Exclude<Tab, "contacts" | "requests">

/** A page in a tab's stack: one of the app's pages, or someone's page on top of one. */
export type Page = Tab | "person"

/** Which page is open. */
export interface Where {
  /** The tab the bar shows, whose stack holds the open page. */
  bar: BarTab
  tab: Tab
  /** The page Contacts opened over, and goes back to. */
  contactsFrom: Opener
  /** Someone's page is open over the page. */
  person: boolean
}

/** What can stop back from leaving the open page. */
export interface Holds {
  /**
   * A sheet is open. It takes its own swipe and back, and keeps both while it cannot be closed, as
   * while a payment proves or before a new paylink is shared.
   */
  sheet: boolean
  /** The account is signing out: nothing else may start. */
  signingOut: boolean
}

/** What back does: leave the open page for the one under it. */
export type BackAction = { kind: "page"; to: Where }

/** The pages of the open tab's stack, its own page first and the open page last. */
export function stackOf({ bar, tab, contactsFrom, person }: Where): [BarTab, ...Page[]] {
  const pages = pagesOf(bar, tab, contactsFrom)
  return person ? [...pages, "person"] : pages
}

/** A deposit address opens over Add money, where its token was picked. */
function pagesOf(bar: BarTab, tab: Tab, contactsFrom: Opener): [BarTab, ...Tab[]] {
  if (isBarTab(tab)) return [tab]
  if (tab === "contacts") return [...pagesOf(bar, contactsFrom, contactsFrom), "contacts"]
  if (tab === "requests") return [...pagesOf(bar, "contacts", contactsFrom), "requests"]
  if (tab === "deposit") return [bar, "addFunds", "deposit"]
  return [bar, tab]
}

/** Where back leads from the open page: the page under it, or nowhere from a tab's own page. */
export function back(where: Where): Where | undefined {
  if (where.person) return { ...where, person: false }
  const pages = stackOf(where)
  const under = pages[pages.length - 2] as Tab | undefined
  return under && { ...where, tab: under }
}

/**
 * What back does now: Android's back, and the swipe from the left edge on iOS, which goes back only
 * where this leaves a page. Nothing while a sheet is open, which takes both first, or while the
 * account signs out.
 */
export function backAction(where: Where, { sheet, signingOut }: Holds): BackAction | undefined {
  if (sheet || signingOut) return undefined
  const to = back(where)
  return to && { kind: "page", to }
}
