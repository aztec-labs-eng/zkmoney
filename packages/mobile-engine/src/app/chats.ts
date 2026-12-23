// Each person's chat on their contact page: front-core's `selectContactChat` over the feed and the
// requests, as the web wallet's contact page reads them, in wallet-features' `roleBubbleOf` bubbles.
import {
  normalizeTag,
  selectContactChat,
  type ChatContact,
  type Contact,
  type Feed,
  type PaymentRequest,
} from "@obsidion/front-core/headless"
import {
  chatContactOf,
  chatMessageOf,
  roleBubbleOf,
  roleBubbleTime,
} from "@obsidion/wallet-features/contacts/contactChat"
import { usdCents } from "@obsidion/wallet-features/money"
import { formatUnits } from "viem"
import type { RequestPostState } from "@obsidion/wallet-features/flows/contacts/requestPosts"
import type { ActivityItem, ChatLine } from "../protocol"

const keyOf = (tag: string) => normalizeTag(tag) ?? tag.toLowerCase()

/** Where a request's own message stands, once the page holds the Operations that send them. */
export type PostOf = (request: PaymentRequest) => RequestPostState | undefined

/** A person's chat: their transfers and the requests exchanged with them, oldest first. */
export function chatLines(
  feed: Feed,
  requests: readonly PaymentRequest[],
  person: ChatContact,
  now: number,
  postOf: PostOf,
): ChatLine[] {
  return selectContactChat(feed, requests, person, now).map((item): ChatLine => {
    const message = chatMessageOf(item, now)
    const { source } = item
    const post = source.kind === "chatRequest" ? postOf(source.request) : undefined
    const view = roleBubbleOf(item.role, post)
    const open = view.request && source.kind === "chatRequest" ? source.request : undefined
    return {
      id: item.id,
      day: message.dateLabel,
      time: roleBubbleTime(message),
      amount:
        (view.request || view.settled) && item.amount !== "detecting"
          ? usdCents(item.amount.money)
          : message.amount,
      ...(message.memo && { memo: message.memo }),
      side: view.side,
      label: view.label,
      icon: view.icon,
      error: view.error,
      struck: view.struck,
      tick: view.tick,
      settled: view.settled,
      ...(source.kind !== "chatRequest" && { activity: source.id }),
      ...(open && {
        request: {
          id: open.id,
          incoming: open.direction === "incoming",
          amount: formatUnits(BigInt(open.amountAtomic), open.tokenDecimals),
          ...(open.note && { note: open.note }),
          ...(post && { post }),
        },
      }),
    }
  })
}

/**
 * Everyone with a contact page: each contact, each person a transfer in `items` names, and each
 * person a request names, by lowercase tag.
 */
export function chatPeople(
  book: readonly Contact[],
  items: readonly ActivityItem[],
  requests: readonly PaymentRequest[],
): Map<string, ChatContact> {
  const people = new Map<string, ChatContact>()
  for (const entry of book) {
    const person = chatContactOf(entry)
    if (person.addressKind === "aztec-l2") people.set(keyOf(person.tag), person)
  }
  for (const item of items) {
    if (item.kind !== "transfer" || !item.counterparty.tag) continue
    const key = keyOf(item.counterparty.tag)
    if (!people.has(key))
      people.set(key, {
        tag: item.counterparty.tag,
        ...(item.counterparty.address && { address: item.counterparty.address }),
        addressKind: "aztec-l2",
      })
  }
  for (const request of requests) {
    const key = keyOf(request.contactTag)
    if (!people.has(key)) people.set(key, { tag: request.contactTag, addressKind: "aztec-l2" })
  }
  return people
}
