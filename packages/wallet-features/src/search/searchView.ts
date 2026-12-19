import { fmt } from "../fmt"
import { linkLike, type PayIntent, type SearchPerson } from "./search"
import copy from "./search.copy"

/** Whom a typed tag names: a contact, or a tag the registry found. */
export interface Payee {
  tag: string
  name?: string
}

/**
 * A row a typed send or request offers. A request with a tag goes to that person; one without makes
 * a link anyone can pay.
 */
export type Offer = Payee & { kind: PayIntent["kind"]; title: string }

/** What the registry said of a typed tag, as a front's lookup reports it. */
export interface RegistryLookup {
  kind: "none" | "looking-up" | "add-offer" | "not-found" | "not-upgraded" | "failed"
}

/** The people, the recent ones first, so the search offers them first. */
export function recentFirst<P extends SearchPerson>(
  people: readonly P[],
  recent: readonly string[] | undefined,
): readonly P[] {
  if (!recent) return people
  const newest = recent.flatMap((tag) => people.filter((p) => p.tag === tag))
  const rest = people.filter((p) => !recent.includes(p.tag))
  return [...newest, ...rest]
}

/** What the registry is asked for: a typed send's tag, or one word, with or without its @. */
export function registryQuery(query: string, intent: PayIntent | undefined): string {
  if (intent?.tag !== undefined) return intent.tag
  if (linkLike(query) || /\s/.test(query.trim())) return ""
  return query
}

/**
 * Whom a typed send or request names: the contact its tag equals, else the people it matches, then
 * the registry's tag. The registry answers last, so its row joins the end and the rows above it
 * stay under a finger. With no tag yet, the suggested people, once recent ones are read.
 */
export function payeesOf<P extends SearchPerson>(
  intent: PayIntent,
  {
    people,
    matches,
    recent,
    registered,
  }: {
    people: readonly P[]
    matches: readonly P[]
    recent: readonly string[] | undefined
    /** The tag the registry found, when it found one. */
    registered: string | undefined
  },
): readonly (P | Payee)[] {
  if (intent.tag === undefined) return recent ? matches : []
  const exact = people.find((p) => p.tag === intent.tag)
  if (exact) return [exact]
  if (registered === undefined) return matches
  return [...matches, { tag: registered }]
}

/**
 * The rows a typed send or request offers. `shown` writes an amount as the front shows it. A row
 * without an amount leaves it to its sheet. Once the account has a tag of its own, `canRequest`, a
 * send that names a tag offers a request from each person beside the send to them, and a request
 * goes to the people it names.
 */
export function offersOf(
  intent: PayIntent,
  payees: readonly Payee[],
  shown: (amount: string) => string,
  canRequest = false,
): Offer[] {
  const amount = intent.amount === undefined ? undefined : shown(intent.amount)
  const send = (to: Payee): Offer => ({
    ...to,
    kind: "send",
    title:
      amount === undefined
        ? fmt(copy.sendTo, { tag: to.tag })
        : fmt(copy.send, { amount, tag: to.tag }),
  })
  const request = (from: Payee): Offer => ({
    ...from,
    kind: "request",
    title:
      amount === undefined
        ? fmt(copy.requestFromAny, { tag: from.tag })
        : fmt(copy.requestFrom, { amount, tag: from.tag }),
  })
  if (intent.kind === "send") {
    // The people a send suggests before a tag is typed stay sends.
    if (!canRequest || intent.tag === undefined) return payees.map(send)
    return payees.flatMap((payee) => [send(payee), request(payee)])
  }
  if (canRequest && payees.length > 0) return payees.map(request)
  if (amount === undefined) return []
  return [{ tag: "", kind: "request", title: fmt(copy.request, { amount }) }]
}

/**
 * The row Enter takes. A send, or a request that names someone, takes only the tag typed, never a
 * suggestion or a look-alike. A request link names nobody, so a request also takes one.
 */
export function enterTarget<O extends Payee>(
  intent: PayIntent | undefined,
  offers: readonly O[],
): O | undefined {
  if (intent?.kind === "send") return offers.find((offer) => offer.tag === intent.tag)
  if (intent?.tag === undefined) return offers[0]
  const { tag } = intent
  return offers.find((offer) => offer.tag === tag || offer.tag === "")
}

/**
 * The registry's row, under what the search found: shown for a tag it found, a typed tag, or a
 * query nothing else matched. A word it lacks shows as no result.
 */
export function registryRow({
  query,
  intent,
  offered,
  matched,
  lookup,
}: {
  query: string
  intent: PayIntent | undefined
  /** Whether a typed send or request offers a row. */
  offered: boolean
  /** Whether the search found people, activity or pages. */
  matched: boolean
  lookup: RegistryLookup
}): "lookup" | "noResults" | undefined {
  if (linkLike(query) || offered) return undefined
  const tagLike = intent?.tag !== undefined || query.trim().startsWith("@")
  if (!tagLike && matched && lookup.kind !== "add-offer") return undefined
  const missing = lookup.kind === "none" || (lookup.kind === "not-found" && !tagLike)
  if (!missing) return "lookup"
  if (!matched) return "noResults"
  return undefined
}
