import type { TagStatus } from "@obsidion/mobile-engine/protocol"

/** A golden ticket's tag step: what is typed, the tag the page drew for it, and the last check. */
export interface TagPick {
  typed: string
  /** The page's drawn @tag, which the field starts on; null once its draw failed. */
  drawn?: string | null
  /** The page's answer for the last tag it checked. */
  check?: { tag: string; status: TagStatus }
}

/** What is typed as a bare tag: no @, no spaces, lower case. The page folds it fully. */
export const foldTag = (typed: string): string => typed.trim().replace(/^@/, "").toLowerCase()

/**
 * Where the tag step stands: `drawing` while the page draws the tag the field starts on, `empty`
 * once the person cleared it, `drawn` on the drawn tag, which is the sign-up's own, `checking`
 * until the page answers for what is typed, then the page's answer.
 */
export type TagVerdict = "drawing" | "empty" | "drawn" | "checking" | TagStatus

export function tagVerdict({ typed, drawn, check }: TagPick): TagVerdict {
  const tag = foldTag(typed)
  if (!tag) return drawn === undefined ? "drawing" : "empty"
  if (tag === drawn) return "drawn"
  if (check?.tag !== tag) return "checking"
  return check.status
}

/** The sign-up may go on with the typed tag. */
export const tagPickable = (verdict: TagVerdict): boolean =>
  verdict === "drawn" || verdict === "available"
