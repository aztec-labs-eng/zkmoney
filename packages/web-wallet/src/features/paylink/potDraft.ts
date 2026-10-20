/**
 * The pre-deploy life of a pot. Its roster is fixed on-chain at deploy, so it starts as a local
 * DRAFT: the creator picks a payout mode, invites contacts over XMTP or hands out an invite link,
 * and only when every invited member has joined (each join carries the member's pot-signing pubkey)
 * can the contract deploy. The draft (roster, mode, threshold, seed) lives here in the account's
 * localStorage namespace — one active draft per account per browser; per-member join state lives in the creator's outgoing
 * RequestStorage rows, flipped by the members' accept/decline signals (or created by an
 * invite-link join).
 *
 * A group has none of this: it is a shared ledger with no contract, so it exists the moment it is
 * named. Only the invite-rail row ids are shared, so both flavors' joins flip the same rows.
 */
import { POT_NAME_MAX_BYTES, potInviteRequestId, sanitizePotName } from "@obsidion/front-core"
import type { ContactRow, PaymentRequest } from "@obsidion/front-core"
import type { SplitPayoutMode } from "@obsidion/core/types"
import type { DraftStorage } from "./linkRecords"

export const POT_DRAFT_KEY = "pot-draft"

export interface PotDraftMember {
  tag: string
  name: string
  address: string
  /** Their pot-signing pubkey when the contact row already holds it: seated without a join. */
  signingPubkey?: string
}

export interface PotDraft {
  draftId: string
  /** Members beyond the creator, invited from contacts. Invite-link joiners live only in rows. */
  members: PotDraftMember[]
  mode: SplitPayoutMode
  threshold: number
  seedAmount: string
  createdAt: number
  /** What the members call it ("Ski trip"). Display only, and optional. */
  name?: string
  /** The new-pot form's choices beyond mode and threshold. Goal in atomic units, decimal. */
  settings?: { goal?: string; date?: number; refundIfMissed: boolean; savings: boolean }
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

/** The invite-rail row ids, defined alongside the stores that hold them. Re-exported so every
 *  caller on this side keeps one import for the draft. */
export {
  parsePotInviteRequestId,
  parsePotLinkRequestId,
  potInviteRequestId,
  potLinkRequestId,
} from "@obsidion/front-core"

/** Rows created by invite-link joins for this draft: accepted invite rows whose tag is not one of
 * the contact invites. */
export function linkJoinerRows(
  rows: PaymentRequest[],
  draftId: string,
  contactTags: string[],
): PaymentRequest[] {
  const prefix = potInviteRequestId(draftId, "")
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

/** When the draft was started, read off its id. */
export function potDraftStartedAt(draftId: string): number | undefined {
  const ms = Number(draftId.split("-")[0])
  return Number.isSafeInteger(ms) && ms > 0 ? ms : undefined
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
 * `<draftId>.<creatorTag>.<mode>[.pot[.<name>]]`. A pot with no name keeps the three-part form
 * every wallet already reads; the flavor marker only appears ahead of a name.
 */
export function potInviteLink(origin: string, invite: PotInvite): string {
  const parts = [invite.draftId, invite.creatorTag, invite.mode]
  const name = sanitizePotName(invite.name)
  if (name) parts.push("pot", encodeInviteName(name))
  return `${origin}/join#${parts.join(".")}`
}

/** Fail-closed: anything malformed reads as null. A group is not joined by link — it has no
 *  escrow to join — so a fragment marked `group` is refused rather than treated as a pot. */
export function parsePotInviteFragment(fragment: string): PotInvite | null {
  const parts = fragment.replace(/^#/, "").split(".")
  if (parts.length < 3 || parts.length > 5) return null
  const [draftId, creatorTag, mode, kind, name] = parts
  if (!draftId || !/^[0-9]+-[a-z0-9]+$/.test(draftId)) return null
  if (!creatorTag || !/^[a-z0-9_-]{1,64}$/i.test(creatorTag)) return null
  if (!isSplitPayoutMode(mode)) return null
  if (kind !== undefined && kind !== "pot") return null
  return {
    draftId,
    creatorTag: creatorTag.toLowerCase(),
    mode,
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
export function potMemberContactOptions(rows: ContactRow[]): PotDraftMember[] {
  return rows
    .filter((r) => r.addressKind === "aztec-l2" && r.address !== "" && r.tag !== "")
    .map((r) => ({
      name: r.name,
      tag: r.tag,
      address: r.address,
      ...(r.potSigningPubkey ? { signingPubkey: r.potSigningPubkey } : {}),
    }))
}
