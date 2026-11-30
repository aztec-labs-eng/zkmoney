/** The contact search's save: whether one runs, and the failure its field shows. */
import type { ErrorCode } from "@obsidion/core/errors"

/**
 * Why a save added nothing: the Registry moved on since the search showed the tag, the fresh read
 * failed, or the contact book refused the add.
 */
export type ContactSaveFailure = Extract<
  ErrorCode,
  "contact.changed" | "contact.unverified" | "contact.unsaved"
>

export interface ContactSearchState {
  /** Bumped by each dismiss: a save from before one adds nothing. */
  generation: number
  /** A save is on its way. */
  saving: boolean
  failure?: {
    code: ContactSaveFailure
    /** The query and dismiss count it belongs to: the field shows it only while both hold. */
    query: string
    generation: number
  }
}

export type ContactSearchEvent =
  | { type: "saving" }
  | { type: "failed"; code: ContactSaveFailure; query: string; generation: number }
  | { type: "settled" }
  | { type: "dismissed" }

export function contactSearchTransition(
  s: ContactSearchState,
  e: ContactSearchEvent,
): ContactSearchState {
  switch (e.type) {
    case "saving":
      return { ...s, saving: true, failure: undefined }
    case "failed":
      // A dismiss since the save began drops its failure.
      if (e.generation !== s.generation) return s
      return { ...s, failure: { code: e.code, query: e.query, generation: e.generation } }
    case "settled":
      return { ...s, saving: false }
    case "dismissed":
      return { ...s, generation: s.generation + 1 }
  }
}
