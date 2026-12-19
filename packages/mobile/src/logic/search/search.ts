import type { ActivityItem, EngineContact, EngineL1Wallet } from "@obsidion/mobile-engine/protocol"
import type {
  DateOrder,
  SearchAction,
  SearchSetting,
  SearchStatus,
} from "@obsidion/wallet-features/search/search"
import { matches, rowView } from "../activity/activity.ts"
import { fill } from "../fill/fill.ts"
import { l1WalletsNamed } from "../withdraw/withdraw.ts"

/**
 * An item as the search reads it: the badge its row shows, and the states a status word finds it
 * in. Sent, received and failed are the Activity page's filters, so an unpaid request is neither
 * sent nor received. Pending is only money on its way, without the open paylinks the page's
 * Pending also lists.
 */
export function searchRow(item: ActivityItem) {
  const { status } = rowView(item)
  const states: [SearchStatus, boolean][] = [
    ["sent", matches(item, "Sent")],
    ["received", matches(item, "Received")],
    ["pending", item.pending],
    ["failed", matches(item, "Failed")],
  ]
  return {
    ...item,
    status: status?.label,
    states: states.flatMap(([state, on]) => (on ? [state] : [])),
  }
}

/** 22 November: a day whose day and month can't be mistaken for each other. */
const PROBE = new Date(2033, 10, 22)

/**
 * Whether `locale`, or the phone's, writes a numeric date's day or its month first: what the search
 * reads "12/3" by. Hermes formats dates on both platforms but has `formatToParts` only in some
 * builds, so the formatted text answers without it. A locale that answers neither way reads day
 * first, as the app writes its own dates.
 */
export function dateOrderOf(locale?: string): DateOrder {
  try {
    const format = new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric" })
    const parts = format.formatToParts?.(PROBE).map(({ type }) => type)
    const text = format.format(PROBE)
    const day = parts ? parts.indexOf("day") : text.indexOf("22")
    const month = parts ? parts.indexOf("month") : text.indexOf("11")
    return day >= 0 && month >= 0 && month < day ? "month-first" : "day-first"
  } catch {
    return "day-first"
  }
}

/**
 * The tag an example send names: the newest the account paid or was paid by, else the newest
 * contact, since the book keeps them in the order they joined.
 */
export function exampleTag(
  contacts: readonly EngineContact[],
  recent: readonly string[] | undefined,
): string | undefined {
  return recent?.find((tag) => contacts.some((c) => c.tag === tag)) ?? contacts.at(-1)?.tag
}

/** The name an example withdrawal types: the first saved wallet's that a typed name finds again. */
export function exampleL1WalletName(l1Wallets: readonly EngineL1Wallet[]): string | undefined {
  return l1Wallets.find((w) => w.name && l1WalletsNamed(l1Wallets, w.name).includes(w))?.name
}

/** The words a suggested action starts with, as typed. `{tag}` is a tag, `{name}` a saved wallet's name. */
export interface SuggestionWords {
  send: string
  /** A send with no contact to name yet. */
  sendAnyone: string
  request: string
  deposit: string
  withdraw: string
  /** A withdrawal with no saved wallet name to type. */
  withdrawAny: string
  addToSavings: string
}

/** An action the empty docked search suggests, and words that start it. */
export interface Suggestion {
  action: SearchAction
  example: string
}

/**
 * What the empty docked search suggests, in order: Send, Receive, Add money, Withdraw, and Add to
 * Savings while a Savings move can be priced. Each comes with words that start it, as the account
 * would type them: a send to `tag`, the contact last paid, and a withdrawal to `l1WalletName`, a
 * saved wallet a typed name finds again.
 */
export function suggestions(
  words: SuggestionWords,
  { tag, l1WalletName, savings }: { tag?: string; l1WalletName?: string; savings: boolean },
): Suggestion[] {
  return [
    { action: "send", example: tag ? fill(words.send, { tag }) : words.sendAnyone },
    { action: "receive", example: words.request },
    { action: "addMoney", example: words.deposit },
    {
      action: "withdraw",
      example: l1WalletName ? fill(words.withdraw, { name: l1WalletName }) : words.withdrawAny,
    },
    ...(savings ? [{ action: "addToSavings" as const, example: words.addToSavings }] : []),
  ]
}

/**
 * Whether a change of a field's text pasted something: it put more than one character in at once,
 * over a selection or not. Text typed or deleted key by key never counts, so a link half typed
 * can't open what the whole link would.
 */
export function isPaste(before: string, after: string): boolean {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let end = 0
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++
  return after.length - start - end > 1
}

/**
 * The settings a query found that the search offers. The demo has no account to log out of, so its
 * search leaves Log out out, as its menu offers Leave demo instead.
 */
export function settingsOffered(
  found: readonly SearchSetting[],
  { logOut }: { logOut: boolean },
): SearchSetting[] {
  return found.filter((setting) => logOut || setting !== "logOut")
}
