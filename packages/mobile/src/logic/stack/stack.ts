/** The app's pages: each tab's own, and the pages that open over a tab's page. */
export type Tab =
  | BarTab
  | "activity"
  | "request"
  | "addFunds"
  | "deposit"
  | "investAsset"
  | "investDeposit"
  | "send"
  | "ask"
  | "withdraw"
  | "contacts"
  /** The requests from people outside the contacts. */
  | "requests"
  /** The unpaid requests, to the account and from it. */
  | "openRequests"
  /** The paylinks the account made that nobody claimed yet. */
  | "openPaylinks"
  | "settings"
  | "protection"
  | "notifications"
  | "split"
  | "splitPage"

/**
 * The tab bar's tabs. Each holds a stack of pages, its own page at the bottom. Every other page,
 * Activity included, opens over the tab it was opened from.
 */
export type BarTab = "accounts" | "wallet" | "savings" | "invest"

/** Whether `tab` is one of the tab bar's, whose page has no page under it. */
export const isBarTab = (tab: Tab): tab is BarTab =>
  tab === "accounts" || tab === "wallet" || tab === "savings" || tab === "invest"

/** The tab bar's tabs, in order. They never change: Android's bar draws a tab added later blank. */
export const BAR_TABS: readonly BarTab[] = ["accounts", "wallet", "savings", "invest"]

/**
 * Whether `on`'s own page is on screen, with no page over it and no sheet or scanner (`covered`).
 * Each tab bar tab holds a copy of the payment notice, and only the open one plays its haptic.
 */
export const tabOpen = (on: BarTab, { tab, person }: Where, covered: boolean): boolean =>
  tab === on && !person && !covered

/** A page that Contacts opens over. */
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
  /** Set when the Invest deposit page opened over Add money or an asset's page rather than over Invest. */
  investFrom?: InvestFrom
  /** Set when the open requests or paylinks opened over Activity rather than over the tab's page. */
  listFrom?: "activity"
  /** Set when the requests from outside the contacts opened over the open ones, not over Contacts. */
  requestsFrom?: "openRequests"
  /** Someone's page is open over the page. */
  person: boolean
}

/** The page an Invest deposit page opened over, when not Investments itself. */
export type InvestFrom = "addFunds" | "investAsset"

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
export function stackOf(where: Where): [BarTab, ...Page[]] {
  const pages = pagesOf(where.tab, where)
  return where.person ? [...pages, "person"] : pages
}

/**
 * A deposit address opens over Add money, where its token was picked, and an Invest deposit over
 * Add money or the asset's page it was picked on. Account protection opens over Settings. A
 * split's page opens over the open requests, which list the splits, as the web's does.
 */
function pagesOf(tab: Tab, where: Where): [BarTab, ...Tab[]] {
  const { bar, contactsFrom, investFrom, listFrom, requestsFrom } = where
  if (isBarTab(tab)) return [tab]
  if (tab === "protection") return [bar, "settings", "protection"]
  if (tab === "contacts") return [...pagesOf(contactsFrom, where), "contacts"]
  if (tab === "requests") return [...pagesOf(requestsFrom ?? "contacts", where), "requests"]
  if ((tab === "openRequests" || tab === "openPaylinks") && listFrom) return [bar, listFrom, tab]
  if (tab === "deposit") return [bar, "addFunds", "deposit"]
  if (tab === "investDeposit" && investFrom) return [bar, investFrom, tab]
  if (tab === "splitPage") return [...pagesOf("openRequests", where), "splitPage"]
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
