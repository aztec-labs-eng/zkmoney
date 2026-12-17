// hermes-check: skipped until S9 -- ZKM-2271
/**
 * Pure view logic for the contacts screens: search filtering, the inline add panel state machine,
 * detail lookup/labeling, and the minimal detail's action set. Kept UI-free so vitest covers it.
 */
import { l2ContactLabel } from "../contactName"
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import {
  contactRowFromEntry,
  isPaymentContactEntry,
  normalizeTag,
  UNLABELED_L1_NAME,
  type Contact,
  type ContactRow,
  type InlineResolveResult,
  type Lookup,
  type NameProbe,
  type QueryState,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import type { ErrorCode } from "@obsidion/core/errors"
import { errorCatalog } from "../errorCatalog"
import type { ContactSearchState } from "../flows/contacts/contactSearchTransition"
import { shortenAddressSm } from "../shortenAddr"
import copy from "./contactsView.copy"

/** The cached type-ahead address is display-only; a commit persists it only when the
 *  fresh-manifest resolution confirms the same address for the same tag. */
export function freshResolutionConfirms(
  cached: InlineResolveResult | null,
  tag: string,
  fresh: RegistryTagResolution,
): boolean {
  return (
    fresh.status === "resolved" &&
    cached?.tag === tag &&
    cached.status === "found" &&
    cached.address === fresh.l2Address
  )
}

/** The tag a contact row shows: an L1 wallet has none, so it shows its shortened address. */
export function shownContactTag(contact: ContactRow): string {
  return contact.addressKind === "ethereum-l1" ? shortenAddressSm(contact.address) : contact.tag
}

/**
 * Whether `query` is the start or the end of `address`, two characters or more past any "0x": a
 * few letters of a tag that happen to sit inside an address never surface it.
 */
export function addressMatches(address: string, query: string): boolean {
  const a = address.toLowerCase()
  const q = query.toLowerCase()
  const head = q.startsWith("0x") ? q.slice(2) : q
  if (head.length >= 2 && a.slice(2).startsWith(head)) return true
  return !q.startsWith("0x") && q.length >= 2 && a.endsWith(q)
}

/**
 * Case-insensitive filter: a shown name or tag that holds the query, or a wallet address that starts
 * or ends with it. A query that starts with "@" is the start of a tag, so it matches tags only, from
 * their first character. The placeholder name an unnamed wallet stores is never matched. Empty
 * query returns everything.
 */
export function filterContacts(contacts: ContactRow[], query: string): ContactRow[] {
  const typed = query.trim()
  const q = typed.replace(/^@/, "").toLowerCase()
  if (!q) return contacts
  if (typed.startsWith("@")) {
    const start = q.replace(/\.zk\.money$/, "")
    return contacts.filter(
      (c) => c.addressKind !== "ethereum-l1" && c.tag.toLowerCase().startsWith(start),
    )
  }
  return contacts.filter(
    (c) =>
      !!shownContactName(c)?.toLowerCase().includes(q) ||
      (c.addressKind === "ethereum-l1"
        ? addressMatches(c.address, q)
        : c.tag.toLowerCase().includes(q)),
  )
}

/**
 * The Contacts page's list: the people the user added or paid. A sender the wallet added stays out
 * until then, as its chat and its requests treat it as not a contact.
 */
export function listedContacts<T extends Pick<ContactRow, "address" | "autoAdded">>(
  contacts: readonly T[],
): T[] {
  return contacts.filter((c) => !c.autoAdded)
}

/** Inline registry resolution fires only when the query has no exact local match (san
 *  already-saved tag surfaces as its directory row, never as a duplicate add offer). The user's
 *  own tag never resolves — it must not surface as an add offer. */
export function shouldResolveInline(
  contacts: ContactRow[],
  query: string,
  ownTag?: string,
): boolean {
  const tag = normalizeTag(query)
  if (!tag) return false
  if (ownTag && normalizeTag(ownTag) === tag) return false
  return !contacts.some((c) => c.tag === tag || c.id === tag)
}

export type InlinePanelState =
  | { kind: "none" }
  | { kind: "looking-up"; tag: string }
  | { kind: "add-offer"; tag: string }
  | { kind: "no-user-found"; tag: string }
  | { kind: "reserved"; tag: string }
  | { kind: "not-upgraded"; tag: string }
  /** A read failed: `code` says why, in place of an answer. */
  | { kind: "failed"; tag: string; code: ErrorCode }

/**
 * Panel under the search field: looking-up → add-offer | no-user-found | reserved | not-upgraded |
 * failed. A tag the Registry does not know but the claim server holds is reserved: its signup waits
 * for a deposit. A tag still on a retired rollup is not-upgraded: its owner has yet to upgrade.
 * `held` is the claim server's answer for a Registry miss; null while it is still asked, and
 * "failed" when it could not be asked.
 */
export function inlinePanelState(
  contacts: ContactRow[],
  query: string,
  lastResolved: InlineResolveResult | null,
  ownTag?: string,
  held: boolean | null | "failed" = false,
): InlinePanelState {
  const tag = normalizeTag(query)
  if (!tag || !shouldResolveInline(contacts, query, ownTag)) return { kind: "none" }
  if (!lastResolved || lastResolved.tag !== tag || lastResolved.status === "resolving") {
    return { kind: "looking-up", tag }
  }
  if (lastResolved.status === "found") return { kind: "add-offer", tag }
  if (lastResolved.status === "not_upgraded") return { kind: "not-upgraded", tag }
  if (lastResolved.status === "failed" || held === "failed")
    return { kind: "failed", tag, code: "contact.unavailable" }
  if (held === null) return { kind: "looking-up", tag }
  return held ? { kind: "reserved", tag } : { kind: "no-user-found", tag }
}

/**
 * What a contact search shows for what was typed, in the side navigation, Send, New request and
 * Split a bill alike: the contacts that match at once, joined by any tag the registry finds. With
 * no contact to match, "Looking up" alone while the registry reads, then its tag or "No one found".
 * `matches` counts the contacts the field lists for the query.
 */
export type SearchShows = "idle" | "looking-up" | "results" | "own" | "no-one"

export function searchShows(
  contacts: ContactRow[],
  query: string,
  matches: number,
  panel: InlinePanelState,
  ownTag?: string,
): SearchShows {
  if (!query.trim()) return "idle"
  const reading =
    panel.kind === "looking-up" ||
    (panel.kind === "none" && shouldResolveInline(contacts, query, ownTag))
  if (reading) return matches > 0 ? "results" : "looking-up"
  if (matches > 0 || (panel.kind !== "none" && panel.kind !== "no-user-found")) return "results"
  const tag = normalizeTag(query)
  if (tag && ownTag && normalizeTag(ownTag) === tag) return "own"
  return "no-one"
}

/**
 * What the inline search knows of `tag`: the Registry's answer, else its last answer for the same
 * tag while that is read again.
 */
export function inlineResolution(
  tag: string | null,
  read: Lookup<RegistryTagResolution>,
  last?: { tag: string; value: RegistryTagResolution },
): InlineResolveResult | null {
  if (!tag) return null
  if (read.status === "failed") return { tag, status: "failed" }
  const value = read.status === "answered" ? read.value : last?.tag === tag ? last.value : undefined
  if (!value) return { tag, status: "resolving" }
  if (value.status === "resolved") return { tag, status: "found", address: value.l2Address }
  return { tag, status: value.status === "staleRollup" ? "not_upgraded" : "not_found" }
}

/**
 * Whether the claim server holds a tag the Registry doesn't know; null until it answers, and
 * "failed" when it could not be read.
 */
export function reservedAnswer(read: Lookup<NameProbe>): boolean | null | "failed" {
  if (read.status === "answered")
    return read.value.status === "reserved" || read.value.status === "blocked-reserved"
  return read.status === "failed" ? "failed" : null
}

/**
 * Whether a tag has upgraded, once this screen's own read of it answers. A failed read answers
 * true: the commit-time resolution is the guard.
 */
export function selectRecipientUpgraded(
  read: QueryState<RegistryTagResolution>,
): boolean | undefined {
  if (read.refreshing || read.status === "pending") return undefined
  if (read.status === "failed" || read.error !== undefined) return true
  return read.value.status !== "staleRollup"
}

/** The contact search's save failure, while the query it was for stands and no dismiss followed. */
export function contactSaveError(s: ContactSearchState, query: string): string {
  const failure = s.failure
  if (!failure || failure.generation !== s.generation || failure.query !== query) return ""
  return errorCatalog[failure.code].words
}

/** Resolve a detail-route param (directory row id, tag, or address) to its stored entry. */
export function findContactEntry(
  entries: readonly Contact[],
  idOrTag: string,
): Contact | undefined {
  const needle = decodeURIComponent(idOrTag)
  const tag = normalizeTag(needle)
  return entries.find(
    (e) =>
      e.tag === tag ||
      e.address.toLowerCase() === needle.toLowerCase() ||
      (isPaymentContactEntry(e) && contactRowFromEntry(e).id === needle),
  )
}

/**
 * The detail page's person: the stored contact, else the registry's unsaved one. A row the wallet
 * added reads unsaved, unless it appeared or changed while the page was open: the page's Send flow
 * saves the person.
 */
export function contactDetail(
  stored: Contact | undefined,
  /** The stored contact when the visit first read the book; null when there was none. */
  first: Contact | null,
  /** The registry's answer for a person not stored; undefined while it is asked. */
  unsaved: Contact | null | undefined,
): { entry: Contact | null | undefined; saved: boolean } {
  if (stored) return { entry: stored, saved: !stored.autoAdded || stored !== first }
  return { entry: unsaved, saved: !unsaved }
}

export const PENDING_HANDSHAKE_LABEL = "Waiting to connect. You can't pay them yet."

/** One-line address-kind description for the detail header. */
export function addressKindLabel(entry: Contact): string {
  switch (entry.addressKind ?? "aztec-l2") {
    case "ethereum-l1":
      return "Ethereum wallet (L1)"
    case "pending-handshake":
      return PENDING_HANDSHAKE_LABEL
    default:
      return "zk.money (Aztec L2)"
  }
}

/** Identity descriptor for `Contacts.removeEntry`, kind-aware so pending-handshake and L1
 *  rows delete correctly. */
export function removeIdentityOf(entry: Contact): {
  address: string
  addressKind?: Contact["addressKind"]
  provider?: string
} {
  return {
    address: entry.address,
    addressKind: entry.addressKind,
    provider: entry.l1Wallet?.provider,
  }
}

/**
 * The name a view shows for a contact. An L1 wallet saved with no name shows none, never the
 * `UNLABELED_L1_NAME` its record stores: the view puts its own word in its place.
 */
export function shownContactName(
  contact: Pick<Contact, "name" | "addressKind">,
): string | undefined {
  return contact.addressKind === "ethereum-l1" && contact.name.trim() === UNLABELED_L1_NAME
    ? undefined
    : contact.name
}

/** Detail-header copy for an L1 wallet, matching DS `ContactRow` (`isL1`). */
export function l1ContactHeader(entry: Contact): { title: string; subtitle: string } {
  const truncated = shortenAddressSm(entry.address)
  const label = shownContactName(entry)?.trim()
  return label
    ? { title: label, subtitle: truncated }
    : { title: truncated, subtitle: "Ethereum wallet" }
}

/** Prefill for the L1 rename field: a real label, else empty. */
export function l1AliasDraft(entry: Contact): string {
  return shownContactName(entry)?.trim() ?? ""
}

/** How Activity and other lists name a saved contact: its rename, else its @tag; an Ethereum
 *  wallet by its label. */
export function contactDisplayName(
  contact: Pick<ContactRow, "name" | "tag" | "addressKind">,
): string {
  if (contact.addressKind === "ethereum-l1")
    return shownContactName(contact) ?? copy.unlabeledWallet
  return l2ContactLabel(contact) ?? `@${contact.tag}`
}

/** Detail header for a zk.money contact: a renamed one leads with its name over its full tag. */
export function l2ContactHeader(entry: Contact): { title: string; subtitle: string } {
  const handle = entry.tag ?? entry.name
  const label = l2ContactLabel(entry)
  return label
    ? { title: label, subtitle: `@${handle}.zk.money` }
    : { title: `@${handle}`, subtitle: ".zk.money" }
}
