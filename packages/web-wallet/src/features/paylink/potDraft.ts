/**
 * The pre-deploy life of a pot or group. Its roster is fixed on-chain at deploy, so it starts as a
 * local DRAFT: the creator picks a payout mode, invites contacts over XMTP or hands out an invite
 * link, and only when every invited member has joined (each join carries the member's pot-signing
 * pubkey) can the contract deploy. The draft (roster, mode, threshold, seed) lives here in
 * localStorage — one active draft per browser; per-member join state lives in the creator's
 * outgoing RequestStorage rows, flipped by the members' accept/decline signals (or created by an
 * invite-link join).
 */
import { POT_NAME_MAX_BYTES, sanitizePotName } from "@obsidion/front-core"
import type { ContactRow, PaymentRequest, PotKind } from "@obsidion/front-core"
import type { SplitPayoutMode } from "@obsidion/core/types"
import type { DraftStorage } from "./linkRecords"

export const POT_DRAFT_KEY = "obsidion.pot-draft"

export interface PotDraftMember {
  tag: string
  name: string
  address: string
}

export interface PotDraft {
  draftId: string
  /** Members beyond the creator, invited from contacts. Invite-link joiners live only in rows. */
  members: PotDraftMember[]
  mode: SplitPayoutMode
  threshold: number
  seedAmount: string
  createdAt: number
  /** Pot (one payout, then settled) or group (long-running). Absent reads as a pot. */
  potKind?: PotKind
  /** What the members call it ("Ski trip"). Display only, and optional. */
  name?: string
}

/** What the create surface, the invite and the join call each flavor. */
export const POT_KIND_LABEL: Record<PotKind, string> = { pot: "pot", group: "group" }

export function isPotKind(value: unknown): value is PotKind {
  return value === "pot" || value === "group"
}

export const SPLIT_MODE_LABEL: Record<SplitPayoutMode, string> = {
  "multisig": "Members sign the payout",
  "creator-only": "You decide the payout",
}

/** Member-facing wording for an invite's payout policy. */
export function splitModeInviteLine(mode: string | undefined, creatorName: string): string {
  return mode === "creator-only"
    ? `${creatorName} decides the payout`
    : "Members sign the payout together"
}

export function isSplitPayoutMode(value: unknown): value is SplitPayoutMode {
  return value === "multisig" || value === "creator-only"
}

/** A draft's flavor; anything unset or malformed reads as a pot. */
export function potKindOfDraft(draft: Pick<PotDraft, "potKind"> | null | undefined): PotKind {
  return draft?.potKind === "group" ? "group" : "pot"
}

/** The outgoing RequestStorage row id for one member's invitation — the accept/decline join key. */
export function potInviteRequestId(draftId: string, tag: string): string {
  return `pot-invite-${draftId}-${tag}`
}

const INVITE_ROW_PREFIX = "pot-invite-"
const LINK_ROW_PREFIX = "pot-link-"

/** The row id the created pot's own message lands under, so a member can pair it with the invite
 *  it fulfils and show one row instead of two. */
export function potLinkRequestId(draftId: string): string {
  return `${LINK_ROW_PREFIX}${draftId}`
}

/** Splits an invite row id back into its parts. A draft id is always `<digits>-<base36>`, so the
 *  rest is the tag, dashes and all. Fail-closed. */
export function parsePotInviteRequestId(id: string): { draftId: string; tag: string } | null {
  if (!id.startsWith(INVITE_ROW_PREFIX)) return null
  const rest = id.slice(INVITE_ROW_PREFIX.length)
  const match = /^([0-9]+-[a-z0-9]+)-(.+)$/.exec(rest)
  return match ? { draftId: match[1]!, tag: match[2]! } : null
}

/** The draft id a created pot's message belongs to, or null when the row is not one. */
export function parsePotLinkRequestId(id: string): string | null {
  return id.startsWith(LINK_ROW_PREFIX) ? id.slice(LINK_ROW_PREFIX.length) || null : null
}

/** Rows created by invite-link joins for this draft: accepted invite rows whose tag is not one of
 * the contact invites. */
export function linkJoinerRows(
  rows: PaymentRequest[],
  draftId: string,
  contactTags: string[],
): PaymentRequest[] {
  const prefix = `${INVITE_ROW_PREFIX}${draftId}-`
  const known = new Set(contactTags.map((t) => t.toLowerCase()))
  return rows.filter(
    (r) =>
      r.id.startsWith(prefix) &&
      r.invite === "split-pot" &&
      r.status === "accepted" &&
      !known.has(r.contactTag.toLowerCase()),
  )
}

export function newPotDraftId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

// ── Invite link ──────────────────────────────────────────────────────────────
//
// `<origin>/join#<draftId>.<creatorTag>.<mode>`: enough for the invitee's wallet to send the same
// accept signal a contact invite would, addressed by the creator's tag. Bearer: anyone with the
// link can join, so the creator sees link joiners on the draft and removes any they don't want.

export interface PotInvite {
  draftId: string
  creatorTag: string
  mode: SplitPayoutMode
  potKind: PotKind
  /** What the creator called it, so the invitee sees it before joining. */
  name?: string
}

/** Base64url, so a name with a dot or a space survives the dot-separated fragment. */
function encodeInviteName(name: string): string {
  const bytes = new TextEncoder().encode(name)
  let binary = ""
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** Fail-closed: an unreadable or oversized name is dropped, never the whole invite. */
function decodeInviteName(encoded: string): string | undefined {
  try {
    const padded = encoded.replace(/-/g, "+").replace(/_/g, "/")
    const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4))
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
    return sanitizePotName(new TextDecoder().decode(bytes))
  } catch {
    return undefined
  }
}

/**
 * `<draftId>.<creatorTag>.<mode>[.<kind>[.<name>]]`. A pot with no name keeps the three-part form
 * every wallet already reads; the later parts only appear when there is something to say.
 */
export function potInviteLink(origin: string, invite: PotInvite): string {
  const parts = [invite.draftId, invite.creatorTag, invite.mode]
  const name = sanitizePotName(invite.name)
  if (invite.potKind === "group" || name) parts.push(invite.potKind)
  if (name) parts.push(encodeInviteName(name))
  return `${origin}/join#${parts.join(".")}`
}

/** Fail-closed: anything malformed reads as null. */
export function parsePotInviteFragment(fragment: string): PotInvite | null {
  const parts = fragment.replace(/^#/, "").split(".")
  if (parts.length < 3 || parts.length > 5) return null
  const [draftId, creatorTag, mode, kind, name] = parts
  if (!draftId || !/^[0-9]+-[a-z0-9]+$/.test(draftId)) return null
  if (!creatorTag || !/^[a-z0-9_-]{1,64}$/i.test(creatorTag)) return null
  if (!isSplitPayoutMode(mode)) return null
  if (kind !== undefined && !isPotKind(kind)) return null
  return {
    draftId,
    creatorTag: creatorTag.toLowerCase(),
    mode,
    potKind: kind === "group" ? "group" : "pot",
    ...(name ? { name: decodeInviteName(name) } : {}),
  }
}

/** Trims a typed name to the wire's byte cap without splitting a character in half. */
export function clampPotName(value: string): string {
  const encoder = new TextEncoder()
  if (encoder.encode(value).length <= POT_NAME_MAX_BYTES) return value
  let out = ""
  for (const char of value) {
    if (encoder.encode(out + char).length > POT_NAME_MAX_BYTES) break
    out += char
  }
  return out
}

/** How much of the cap a typed name uses, for the counter that only shows near the limit. */
export function potNameBytes(value: string): number {
  return new TextEncoder().encode(value).length
}

export function savePotDraft(storage: DraftStorage, draft: PotDraft): void {
  storage.setItem(POT_DRAFT_KEY, JSON.stringify(draft))
}

/** Fail-closed: anything malformed reads as "no draft". Drafts written before `mode` existed read
 * as multisig. */
export function loadPotDraft(storage: DraftStorage): PotDraft | null {
  const raw = storage.getItem(POT_DRAFT_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as PotDraft
    const memberOk = (m: unknown): m is PotDraftMember => {
      if (!m || typeof m !== "object") return false
      const r = m as Partial<PotDraftMember>
      return (
        typeof r.tag === "string" && typeof r.name === "string" && typeof r.address === "string"
      )
    }
    if (
      typeof parsed.draftId !== "string" ||
      parsed.draftId === "" ||
      !Array.isArray(parsed.members) ||
      !parsed.members.every(memberOk) ||
      typeof parsed.threshold !== "number" ||
      !Number.isInteger(parsed.threshold) ||
      parsed.threshold < 1 ||
      typeof parsed.seedAmount !== "string" ||
      typeof parsed.createdAt !== "number" ||
      (parsed.mode !== undefined && !isSplitPayoutMode(parsed.mode)) ||
      (parsed.potKind !== undefined && !isPotKind(parsed.potKind)) ||
      (parsed.name !== undefined && typeof parsed.name !== "string")
    ) {
      return null
    }
    return { ...parsed, mode: parsed.mode ?? "multisig" }
  } catch {
    return null
  }
}

export function clearPotDraft(storage: DraftStorage): void {
  storage.removeItem(POT_DRAFT_KEY)
}

/** Tagged L2 contacts, the only rows a pot roster can hold (L1 wallets are not Aztec members). */
export function potMemberContactOptions(
  rows: ContactRow[],
): Array<{ name: string; tag: string; address: string }> {
  return rows
    .filter((r) => r.addressKind === "aztec-l2" && r.address !== "" && r.tag !== "")
    .map((r) => ({ name: r.name, tag: r.tag, address: r.address }))
}
