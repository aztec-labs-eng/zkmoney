/**
 * Pure view logic for the contacts screens: search filtering, the inline add panel state machine,
 * detail lookup/labeling, and the minimal detail's action set. Kept UI-free so vitest covers it.
 */
import {
  contactRowFromEntry,
  isPaymentContactEntry,
  normalizeTag,
  shortenAddressSm,
  type Contact,
  type ContactRow,
  type InlineResolveResult,
  type RegistryTagResolution,
} from "@obsidion/front-core"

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

/** Case-insensitive substring filter over name and tag. Empty query returns everything. */
export function filterContacts(contacts: ContactRow[], query: string): ContactRow[] {
  const q = query.trim().replace(/^@/, "").toLowerCase()
  if (!q) return contacts
  return contacts.filter((c) => c.name.toLowerCase().includes(q) || c.tag.toLowerCase().includes(q))
}

/** Inline registry resolution fires only when the query has no exact local match (san
 *  already-saved tag surfaces as its directory row, never as a duplicate add offer). */
export function shouldResolveInline(contacts: ContactRow[], query: string): boolean {
  const tag = normalizeTag(query)
  if (!tag) return false
  return !contacts.some((c) => c.tag === tag || c.id === tag)
}

export type InlinePanelState =
  | { kind: "none" }
  | { kind: "looking-up"; tag: string }
  | { kind: "add-offer"; tag: string }
  | { kind: "no-user-found"; tag: string }

/** Panel under the search field: looking-up → add-offer | no-user-found. */
export function inlinePanelState(
  contacts: ContactRow[],
  query: string,
  lastResolved: InlineResolveResult | null,
): InlinePanelState {
  const tag = normalizeTag(query)
  if (!tag || !shouldResolveInline(contacts, query)) return { kind: "none" }
  if (!lastResolved || lastResolved.tag !== tag || lastResolved.status === "resolving") {
    return { kind: "looking-up", tag }
  }
  if (lastResolved.status === "found") return { kind: "add-offer", tag }
  return { kind: "no-user-found", tag }
}

/** Resolve a detail-route param (directory row id, tag, or address) to its stored entry. */
export function findContactEntry(entries: Contact[], idOrTag: string): Contact | undefined {
  const needle = decodeURIComponent(idOrTag)
  return entries.find(
    (e) =>
      e.tag === needle ||
      e.address.toLowerCase() === needle.toLowerCase() ||
      (isPaymentContactEntry(e) && contactRowFromEntry(e).id === needle),
  )
}

/** One-line address-kind description for the detail header. */
export function addressKindLabel(entry: Contact): string {
  switch (entry.addressKind ?? "aztec-l2") {
    case "ethereum-l1":
      return "Ethereum wallet (L1)"
    case "pending-handshake":
      return "Handshake pending — not yet payable"
    default:
      return "zk.money (Aztec L2)"
  }
}

/** Identity descriptor for `ContactStorage.removeEntry`, kind-aware so pending-handshake and L1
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

const L1_PLACEHOLDER_NAME = "External Wallet"

/** Detail-header copy for an L1 wallet, matching DS `ContactRow` (`isL1`). */
export function l1ContactHeader(entry: Contact): { title: string; subtitle: string } {
  const labelled = !!entry.name?.trim() && entry.name.trim() !== L1_PLACEHOLDER_NAME
  const truncated = shortenAddressSm(entry.address)
  if (labelled) return { title: entry.name.trim(), subtitle: truncated }
  return { title: truncated, subtitle: "Ethereum wallet" }
}

/** Prefill for the L1 rename field: a real label, else empty (not "External Wallet"). */
export function l1AliasDraft(entry: Contact): string {
  const name = entry.name?.trim() ?? ""
  return name && name !== L1_PLACEHOLDER_NAME ? name : ""
}

/** Send/Request picker: L1 rows open detail (bridge CTAs), L2 rows open the pay rail. */
export function recipientPickerPath(
  id: string,
  addressKind: ContactRow["addressKind"] | undefined,
  mode: "send" | "request",
): string {
  const encoded = encodeURIComponent(id)
  if (addressKind === "ethereum-l1") return `/contacts/${encoded}`
  return `/contacts/${encoded}/${mode}`
}
