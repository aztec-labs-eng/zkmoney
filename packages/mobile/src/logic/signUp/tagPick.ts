import type { TagStatus } from "@obsidion/mobile-engine/protocol"
import { typedTag } from "../contacts/contacts.ts"

/** A paylink sign-up's tag step: what is typed, the tag the page drew for it, and the last check. */
export interface TagPick {
  typed: string
  /**
   * The page's drawn @tag, which the field starts on; null once its draw failed, or with a golden
   * ticket, which pays for no drawn tag.
   */
  drawn?: string | null
  /** The page's answer for the last tag it checked. */
  check?: { tag: string; status: TagStatus }
}

/**
 * Where the tag step stands: `drawing` while the page draws the tag the field starts on, `empty`
 * once the person cleared it, `drawn` on the drawn tag, which is the sign-up's own, `checking`
 * until the page answers for what is typed, then the page's answer.
 */
export type TagVerdict = "drawing" | "empty" | "drawn" | "checking" | TagStatus

export function tagVerdict({ typed, drawn, check }: TagPick): TagVerdict {
  const tag = typedTag(typed)
  if (!tag) return drawn === undefined ? "drawing" : "empty"
  if (tag === drawn) return "drawn"
  if (check?.tag !== tag) return "checking"
  return check.status
}

/** The sign-up may go on with the typed tag. */
export const tagPickable = (verdict: TagVerdict): boolean =>
  verdict === "drawn" || verdict === "available"
