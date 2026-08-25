/**
 * The pre-deploy life of a split link. Its roster is fixed on-chain at deploy, so it starts as a
 * local DRAFT: the creator picks a payout mode, invites contacts over XMTP or hands out an invite
 * link, and only when every invited member has joined (each join carries the member's pot-signing
 * pubkey) can the contract deploy. The draft (roster, mode, threshold, seed) lives here in
 * localStorage — one active draft per browser; per-member join state lives in the creator's
 * outgoing RequestStorage rows, flipped by the members' accept/decline signals (or created by an
 * invite-link join).
 */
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
}

/** A group carries a fourth part; a pot link keeps the three-part form every wallet already reads. */
export function potInviteLink(origin: string, invite: PotInvite): string {
  const base = `${origin}/join#${invite.draftId}.${invite.creatorTag}.${invite.mode}`
  return invite.potKind === "group" ? `${base}.group` : base
}

/** Fail-closed: anything malformed reads as null. */
export function parsePotInviteFragment(fragment: string): PotInvite | null {
  const parts = fragment.replace(/^#/, "").split(".")
  if (parts.length !== 3 && parts.length !== 4) return null
  const [draftId, creatorTag, mode, kind] = parts
  if (!draftId || !/^[0-9]+-[a-z0-9]+$/.test(draftId)) return null
  if (!creatorTag || !/^[a-z0-9_-]{1,64}$/i.test(creatorTag)) return null
  if (!isSplitPayoutMode(mode)) return null
  if (kind !== undefined && !isPotKind(kind)) return null
  return {
    draftId,
    creatorTag: creatorTag.toLowerCase(),
    mode,
    potKind: kind === "group" ? "group" : "pot",
  }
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
      (parsed.potKind !== undefined && !isPotKind(parsed.potKind))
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
