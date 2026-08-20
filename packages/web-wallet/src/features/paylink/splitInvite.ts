/**
 * Invite-flow glue for split links.
 *
 * The roster is fixed at creation, so inviting someone WITHOUT a wallet is a two-visit flow built
 * on the existing connect handshake: the creator shares their `/connect#…` link, the invitee
 * onboards and connect-back lands them in the creator's contacts, and the creator finishes the
 * link from a persisted draft. This module holds the pure pieces: draft persistence (fail-closed
 * decode) and the contact-roster shaping the member picker consumes.
 */
import type { ContactRow } from "@obsidion/front-core"

export const SPLIT_DRAFT_KEY = "obsidion.split-link-draft"

export interface SplitDraft {
  memberInputs: string[]
  threshold: number
  seedAmount: string
}

/** Minimal storage surface so tests inject a plain Map-backed fake. */
export interface DraftStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function saveSplitDraft(storage: DraftStorage, draft: SplitDraft): void {
  storage.setItem(SPLIT_DRAFT_KEY, JSON.stringify(draft))
}

/** Fail-closed: anything malformed or shape-mismatched reads as "no draft". */
export function loadSplitDraft(storage: DraftStorage): SplitDraft | null {
  const raw = storage.getItem(SPLIT_DRAFT_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as SplitDraft
    if (
      !Array.isArray(parsed.memberInputs) ||
      !parsed.memberInputs.every((m) => typeof m === "string") ||
      typeof parsed.threshold !== "number" ||
      !Number.isInteger(parsed.threshold) ||
      parsed.threshold < 1 ||
      typeof parsed.seedAmount !== "string"
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function clearSplitDraft(storage: DraftStorage): void {
  storage.removeItem(SPLIT_DRAFT_KEY)
}

/** A draft worth restoring carries at least one non-empty member row. */
export function draftHasContent(draft: SplitDraft | null): draft is SplitDraft {
  return !!draft && draft.memberInputs.some((m) => m.trim() !== "")
}

export interface SplitMemberOption {
  name: string
  tag: string
  address: string
}

/** Tagged L2 contacts, the only rows a split roster can hold (L1 wallets are not Aztec members). */
export function splitMemberContactOptions(rows: ContactRow[]): SplitMemberOption[] {
  return rows
    .filter((r) => r.addressKind === "aztec-l2" && r.address !== "")
    .map((r) => ({ name: r.name, tag: r.tag, address: r.address }))
}
