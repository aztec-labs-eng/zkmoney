// hermes-check: skipped until S9 -- ZKM-2271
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

export function shownContactTag(contact: ContactRow): string {
  return contact.addressKind === "ethereum-l1" ? shortenAddressSm(contact.address) : contact.tag
}

export function addressMatches(address: string, query: string): boolean {
  const a = address.toLowerCase()
  const q = query.toLowerCase()
  const head = q.startsWith("0x") ? q.slice(2) : q
  if (head.length >= 2 && a.slice(2).startsWith(head)) return true
  return !q.startsWith("0x") && q.length >= 2 && a.endsWith(q)
}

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

export function listedContacts<T extends Pick<ContactRow, "address" | "autoAdded">>(
  contacts: readonly T[],
): T[] {
  return contacts.filter((c) => !c.autoAdded)
}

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
  | { kind: "failed"; tag: string; code: ErrorCode }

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

export function reservedAnswer(read: Lookup<NameProbe>): boolean | null | "failed" {
  if (read.status === "answered")
    return read.value.status === "reserved" || read.value.status === "blocked-reserved"
  return read.status === "failed" ? "failed" : null
}

export function selectRecipientUpgraded(
  read: QueryState<RegistryTagResolution>,
): boolean | undefined {
  if (read.refreshing || read.status === "pending") return undefined
  if (read.status === "failed" || read.error !== undefined) return true
  return read.value.status !== "staleRollup"
}

export function contactSaveError(s: ContactSearchState, query: string): string {
  const failure = s.failure
  if (!failure || failure.generation !== s.generation || failure.query !== query) return ""
  return errorCatalog[failure.code].words
}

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

export function contactDetail(
  stored: Contact | undefined,
  first: Contact | null,
  unsaved: Contact | null | undefined,
): { entry: Contact | null | undefined; saved: boolean } {
  if (stored) return { entry: stored, saved: !stored.autoAdded || stored !== first }
  return { entry: unsaved, saved: !unsaved }
}

export const PENDING_HANDSHAKE_LABEL = "Waiting to connect. You can't pay them yet."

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

export function shownContactName(
  contact: Pick<Contact, "name" | "addressKind">,
): string | undefined {
  return contact.addressKind === "ethereum-l1" && contact.name.trim() === UNLABELED_L1_NAME
    ? undefined
    : contact.name
}

export function l1ContactHeader(entry: Contact): { title: string; subtitle: string } {
  const truncated = shortenAddressSm(entry.address)
  const label = shownContactName(entry)?.trim()
  return label
    ? { title: label, subtitle: truncated }
    : { title: truncated, subtitle: "Ethereum wallet" }
}

export function l1AliasDraft(entry: Contact): string {
  return shownContactName(entry)?.trim() ?? ""
}

export function contactDisplayName(
  contact: Pick<ContactRow, "name" | "tag" | "addressKind">,
): string {
  if (contact.addressKind === "ethereum-l1")
    return shownContactName(contact) ?? copy.unlabeledWallet
  return l2ContactLabel(contact) ?? `@${contact.tag}`
}

export function l2ContactHeader(entry: Contact): { title: string; subtitle: string } {
  const handle = entry.tag ?? entry.name
  const label = l2ContactLabel(entry)
  return label
    ? { title: label, subtitle: `@${handle}.zk.money` }
    : { title: `@${handle}`, subtitle: ".zk.money" }
}
