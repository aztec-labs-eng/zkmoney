import type { EngineContacts } from "@obsidion/mobile-engine/protocol"
import { fill } from "../fill/fill.ts"
import { checkAmount, decimalAmount, type Balance } from "./pay.ts"

/** A request's fixed amount in two-decimal form (`20.00`), or none when the payer types it. */
export function fixedRequestAmount(amount: string | undefined): string | undefined {
  if (!amount || !(Number(amount) > 0)) return undefined
  return decimalAmount(amount) || amount
}

/**
 * The line under a request's pay sheet title, as wallet-features' `sharePayWords` gives the web's:
 * a split's share reads as the person's share of the bill, and another request by its note. The
 * app can't bundle `sharePay`, whose amounts import core, so the sheet passes the same `words`, from
 * `SplitLandingScreen.copy`.
 */
export function shareLine(
  { note, splitShare }: { note?: string; splitShare?: true },
  words: Record<"yourShareOf" | "yourShare", string>,
): string | undefined {
  if (!splitShare) return note || undefined
  return note ? fill(words.yourShareOf, { note }) : words.yourShare
}

/**
 * Whether paying a request link adds its requester to the contacts, which its sheet says, as the
 * web's does: the page's `send` saves its payee, while the book is read and holds nobody the person
 * saved under their @tag or at the link's account (`pin`). A contact's request has no `pin`.
 */
export function savesRequester(
  contacts: EngineContacts | undefined,
  tag: string,
  pin: string | undefined,
): boolean {
  if (!pin || !contacts?.complete) return false
  const lower = tag.toLowerCase()
  const pinned = pin.toLowerCase()
  return !contacts.all.some(
    (c) =>
      !c.autoAdded && (c.tag.toLowerCase() === lower || c.address.toLowerCase().startsWith(pinned)),
  )
}

/**
 * Whether the balance pays a request's fixed `amount` now, so the pay sheet that Add money left opens
 * again. An unread balance pays nothing yet.
 */
export const covers = (amount: string, balance: Balance | undefined): boolean =>
  !!balance && checkAmount(amount, balance) === "ok"
