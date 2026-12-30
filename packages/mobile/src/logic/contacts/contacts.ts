import type {
  ActivityItem,
  ChatRequest,
  EngineChats,
  EngineContact,
  EngineContacts,
  EngineFailure,
  ChatLine as Bubble,
} from "@obsidion/mobile-engine/protocol"
import { signedFigure } from "../activity/activity.ts"
import { signed } from "../amount/amount.ts"
import { fill } from "../fill/fill.ts"
import type { TagCheck } from "../pay/pay.ts"
import { clock, dayLabel } from "../time/time.ts"
import { copy } from "./contacts.copy.ts"

/** A chat bubble's pill: the page's words, except on an open request someone sent the user. */
export const bubbleLabel = (line: Bubble) => (line.request?.incoming ? copy.requested : line.label)

/** Someone a contact page shows: a contact, or a tag a search found that the book lacks. */
export interface Person {
  tag: string
  /** The account the search found the tag registered to. */
  address?: string
}

/** A typed tag in the form the book keeps it: without its @, lowercased. */
export const typedTag = (typed: string) => typed.trim().replace(/^@/, "").toLowerCase()

/** The contacts whose name or tag holds the query, as the web's search filters them. */
export function filterContacts(all: readonly EngineContact[], query: string): EngineContact[] {
  const q = typedTag(query)
  if (!q) return []
  return all.filter((c) => c.name.toLowerCase().includes(q) || c.tag.includes(q))
}

/** A name that reads as an address, as one saved before its tag resolved does: it never shows. */
export const nameIsAddress = (name: string) => /^0x[0-9a-f]+$/i.test(name.trim())

/** The name the user gave a contact, when it is not their tag. */
export function givenName({ tag, name }: Pick<EngineContact, "tag" | "name">): string | undefined {
  const label = name.trim()
  return label && label !== tag && !nameIsAddress(label) ? label : undefined
}

export interface ContactWords {
  title: string
  subtitle: string
  /** The name the avatar takes its letter from; it takes its colors from the tag. */
  initial: string
}

/** A row's words, as the web's `ContactRow`: a given name over the full tag, else the @tag. */
export function rowWords(contact: Pick<EngineContact, "tag" | "name">): ContactWords {
  const { tag } = contact
  const name = givenName(contact)
  return name
    ? { title: name, subtitle: fill(copy.fullTag, { tag }), initial: name }
    : { title: fill(copy.handle, { tag }), subtitle: copy.domain, initial: tag }
}

/** A contact page's head, as the web's: a given name over the full tag, else the @tag. */
export function headWords(contact: Pick<EngineContact, "tag" | "name">): ContactWords {
  const words = rowWords(contact)
  return givenName(contact) ? words : { ...words, subtitle: copy.dotDomain }
}

/** The bubble of the open request `id` in `tag`'s chat, once the chat shows it. */
export const requestLine = (
  chats: EngineChats | undefined,
  tag: string,
  id: string,
): Bubble | undefined => chats?.byTag[tag.toLowerCase()]?.find((line) => line.request?.id === id)

/** A request from someone outside the contact book: who sent it, and its bubble in their chat. */
export interface NonContactAsk {
  tag: string
  line: Bubble
  request: ChatRequest
}

/**
 * The open requests from people outside the contact book, newest first, as the web's inbox for them
 * lists them. A request is left out until its sender's chat shows it.
 */
export function nonContactAsks(chats: EngineChats | undefined): NonContactAsk[] {
  if (!chats) return []
  return chats.nonContact.flatMap(({ id, tag }) => {
    const line = requestLine(chats, tag, id)
    return line?.request ? [{ tag, line, request: line.request }] : []
  })
}

/** Who sent those requests, under the entry to them: two by their tag, then how many more. */
export function requestersLine(asks: readonly Pick<NonContactAsk, "tag">[]): string {
  const tags = [...new Set(asks.map(({ tag }) => tag))]
  const [first = "", second = ""] = tags.map((tag) => fill(copy.handle, { tag }))
  if (tags.length === 1) return fill(copy.requesters.one, { first })
  if (tags.length === 2) return fill(copy.requesters.two, { first, second })
  return fill(copy.requesters.more, { first, second, more: String(tags.length - 2) })
}

/** How many recent people Send and Request money offer, as the web's Send. */
export const RECENT_PEOPLE = 4

/** The contacts the account last paid or was paid by, newest first. */
export function recentOf(contacts: EngineContacts | undefined, limit: number): EngineContact[] {
  if (!contacts) return []
  const byTag = new Map(contacts.all.map((c) => [c.tag, c]))
  return contacts.recent.flatMap((tag) => byTag.get(tag) ?? []).slice(0, limit)
}

/** Whether a search asks the registry: for a tag nobody in the book has, but the account's own. */
export function asksRegistry(
  all: readonly EngineContact[],
  query: string,
  ownTag: string | undefined,
): boolean {
  const tag = typedTag(query)
  if (!tag || (ownTag && typedTag(ownTag) === tag)) return false
  return !all.some((c) => c.tag === tag)
}

/** What a search shows under the contacts it matched, as the web's. */
export type Lookup =
  | { kind: "none" }
  | { kind: "looking-up" }
  | { kind: "add-offer"; tag: string; address: string }
  | { kind: "not-found"; tag: string }
  | { kind: "not-upgraded"; tag: string }
  | { kind: "failed"; failure: EngineFailure }

export function lookupOf(
  all: readonly EngineContact[],
  query: string,
  ownTag: string | undefined,
  looked: TagCheck,
): Lookup {
  if (!asksRegistry(all, query, ownTag)) return { kind: "none" }
  const current = "typed" in looked && looked.typed === query.trim()
  switch (looked.status) {
    case "payable":
      return current && looked.address
        ? { kind: "add-offer", tag: looked.tag, address: looked.address }
        : { kind: "looking-up" }
    case "unknown":
      return current ? { kind: "not-found", tag: typedTag(query) } : { kind: "looking-up" }
    case "notUpgraded":
      return current ? { kind: "not-upgraded", tag: looked.tag } : { kind: "looking-up" }
    case "invalid":
      return { kind: "not-found", tag: typedTag(query) }
    case "failed":
      return { kind: "failed", failure: looked.failure }
    default:
      return { kind: "looking-up" }
  }
}

/** Whoever a transfer moved funds with, when the chain verified their tag, or a request was sent to. */
export function counterpartyOf(item: ActivityItem): Person | undefined {
  const party = item.kind === "transfer" || item.kind === "request" ? item.counterparty : undefined
  if (!party?.tag) return undefined
  const { tag, address } = party
  return { tag, ...(address && { address }) }
}

/** The contact behind a person, whether the user saved them, and the account they are. */
export function personOf(contacts: EngineContacts | undefined, person: Person) {
  const contact = contacts?.all.find((c) => c.tag === person.tag)
  return {
    contact,
    /** In the book, and not only because a transfer filed them there. */
    saved: !!contact && !contact.autoAdded,
    address: contact?.address ?? person.address,
  }
}

/** The book's contact for `tag`, whatever its case, as the page matches a request to its sender. */
export function contactOf(contacts: EngineContacts | undefined, tag: string) {
  const lower = tag.toLowerCase()
  return contacts?.all.find((c) => c.tag.toLowerCase() === lower)
}

/** Whom a request's sheet names, and whether Send can pay them, from Notifications or their chat. */
export function requestParty(contacts: EngineContacts | undefined, person: Person) {
  const contact = contactOf(contacts, person.tag)
  const tag = contact?.tag ?? person.tag
  const { title, initial } = headWords(contact ?? { tag, name: tag })
  return { tag, who: { title, initial }, canPay: !!(contact?.address ?? person.address) }
}

/** A payment a chat shows: a transfer with a person, or a withdrawal to or deposit from a wallet. */
type ChatItem = Extract<ActivityItem, { kind: "transfer" | "withdrawal" | "deposit" }>

/** A payment as a wallet page's chat shows it. */
export interface ChatLine {
  item: ChatItem
  /** The label over the day's bubbles. */
  day: string
  side: "left" | "right"
  state: "done" | "pending" | "failed"
  label: string
  amount: string
  time: string
  memo?: string
}

/** Payments as chat bubbles, oldest first. */
export function chatLines(items: readonly ChatItem[], now: number): ChatLine[] {
  return [...items]
    .sort((a, b) => a.ts - b.ts)
    .map((item) => {
      const failed = "state" in item && item.state === "failed"
      const state = failed ? "failed" : item.pending ? "pending" : "done"
      const side = item.direction === "out" ? "right" : "left"
      const done = side === "right" ? copy.chat.sent : copy.chat.received
      return {
        item,
        day: dayLabel(item.ts, now),
        side,
        state,
        label: state === "done" ? done : copy.chat[state],
        amount: signedFigure(item),
        time: state === "done" ? clock(item.ts) : copy.chat[state],
        ...(item.note && { memo: item.note }),
      }
    })
}

/**
 * A contact chat's bubble figure, with the sign of the way its money moves the balance (Théo,
 * 2026-12-04). The account's transfers take from it and the contact's add to it, failed or not. A
 * request asks for money in when the account sent it and out when the contact did: a paid request
 * is one the contact sent and the account paid, and a declined one is the account's.
 */
export function bubbleFigure({ amount, request, settled, side }: Bubble): string {
  if (request) return signed(amount, request.incoming ? "out" : "in")
  return signed(amount, settled || side === "right" ? "out" : "in")
}
