/**
 * The pre-deploy life of a shared pot. A pot's roster is fixed on-chain at deploy, so the pot
 * starts as a local DRAFT: the creator picks contacts, each gets an XMTP invitation, and only when
 * every member has accepted can the contract deploy. The draft (roster, threshold, seed) lives
 * here in localStorage — one active draft per browser; per-member join state lives in the
 * creator's outgoing RequestStorage rows, flipped by the members' accept/decline signals.
 */
import type { ContactRow } from "@obsidion/front-core"
import type { DraftStorage } from "./linkRecords"

export const POT_DRAFT_KEY = "obsidion.pot-draft"

export interface PotDraftMember {
  tag: string
  name: string
  address: string
}

export interface PotDraft {
  draftId: string
  /** Members beyond the creator. */
  members: PotDraftMember[]
  threshold: number
  seedAmount: string
  createdAt: number
}

/** The outgoing RequestStorage row id for one member's invitation — the accept/decline join key. */
export function potInviteRequestId(draftId: string, tag: string): string {
  return `pot-invite-${draftId}-${tag}`
}

export function newPotDraftId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export function savePotDraft(storage: DraftStorage, draft: PotDraft): void {
  storage.setItem(POT_DRAFT_KEY, JSON.stringify(draft))
}

/** Fail-closed: anything malformed reads as "no draft". */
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
      typeof parsed.createdAt !== "number"
    ) {
      return null
    }
    return parsed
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
