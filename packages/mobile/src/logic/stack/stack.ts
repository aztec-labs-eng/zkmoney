/** The app's pages: each tab's own, and the pages that open over a tab's page. */
export type Tab =
  | "wallet"
  | "activity"
  | "request"
  | "deposit"
  | "send"
  | "withdraw"
  /** Send to an address, which Send opens. */
  | "address"
  | "contacts"
  | "settings"
  | "notifications"

/**
 * The tab bar's tabs. Each holds a stack of pages, its own page at the bottom. Wallet is the only one
 * for now, so every other page, Activity included, opens over it.
 */
export type BarTab = "wallet"

/** A page that Contacts opens over. */
export type Opener = Exclude<Tab, "contacts">

/** A page in a tab's stack: one of the app's pages, or someone's page on top of one. */
export type Page = Tab | "person"

/** Which page is open. */
export interface Where {
  tab: Tab
  /** The page Contacts opened over, and goes back to. */
  contactsFrom: Opener
  /** Someone's page is open over the page. */
  person: boolean
}

/** What can stop back from leaving the open page. */
export interface Holds {
  /** The shell's menu is open: Android's back closes it first, and the swipe waits for it. */
  menu: boolean
  /**
   * A sheet is open. It takes its own swipe and back, and keeps both while it cannot be closed, as
   * while a payment proves or before a new paylink is shared.
   */
  sheet: boolean
  /** The account is signing out: nothing else may start. */
  signingOut: boolean
}

/** What back does: close the menu, or leave the open page for the one under it. */
export type BackAction = { kind: "menu" } | { kind: "page"; to: Where }

/** The pages of the open tab's stack, its own page first and the open page last. */
export function stackOf({ tab, contactsFrom, person }: Where): [BarTab, ...Page[]] {
  const pages = pagesOf(tab, contactsFrom)
  return person ? [...pages, "person"] : pages
}

function pagesOf(tab: Tab, contactsFrom: Opener): [BarTab, ...Tab[]] {
  if (tab === "wallet") return [tab]
  if (tab === "contacts") return [...pagesOf(contactsFrom, contactsFrom), "contacts"]
  if (tab === "address") return ["wallet", "send", "address"]
  return ["wallet", tab]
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
export function backAction(
  where: Where,
  { menu, sheet, signingOut }: Holds,
): BackAction | undefined {
  if (sheet || signingOut) return undefined
  if (menu) return { kind: "menu" }
  const to = back(where)
  return to && { kind: "page", to }
}
