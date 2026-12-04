import { fmt } from "../fmt"
import { type Intent, linkLike, type SearchPerson } from "./search"
import copy from "./search.copy"

/** Whom a typed tag names: a contact, or a tag the registry found. */
export interface Payee {
  tag: string
  name?: string
}

/** A row a typed send or request offers. A request makes a link anyone can pay, whoever it names. */
export type Offer = Payee & { kind: Intent["kind"]; title: string }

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
export function registryQuery(query: string, intent: Intent | undefined): string {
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
  intent: Intent,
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
 * The rows a typed send or request offers. `shown` writes an amount as the front shows it. A send
 * without an amount names only its payee, and the pay sheet asks for the amount.
 */
export function offersOf(
  intent: Intent,
  payees: readonly Payee[],
  shown: (amount: string) => string,
): Offer[] {
  if (intent.kind === "send") {
    const { kind, amount } = intent
    return payees.map((to) => ({
      ...to,
      kind,
      title:
        amount === undefined
          ? fmt(copy.sendTo, { tag: to.tag })
          : fmt(copy.send, { amount: shown(amount), tag: to.tag }),
    }))
  }
  const { kind } = intent
  const amount = shown(intent.amount)
  if (payees.length === 0) return [{ tag: "", kind, title: fmt(copy.request, { amount }) }]
  return payees.map((from) => ({
    ...from,
    kind,
    title: fmt(copy.requestFrom, { amount, tag: from.tag }),
  }))
}

/** The row Enter takes. A send takes only the tag typed, never a suggestion or a look-alike. */
export function enterTarget<O extends Payee>(
  intent: Intent | undefined,
  offers: readonly O[],
): O | undefined {
  if (intent?.kind === "send") return offers.find((offer) => offer.tag === intent.tag)
  return offers[0]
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
  intent: Intent | undefined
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
