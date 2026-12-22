import type { ErrorCode } from "@obsidion/core/errors"

export type ContactSaveFailure = Extract<
  ErrorCode,
  "contact.changed" | "contact.unverified" | "contact.unsaved"
>

export interface ContactSearchState {
  generation: number
  saving: boolean
  failure?: {
    code: ContactSaveFailure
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
      if (e.generation !== s.generation) return s
      return { ...s, failure: { code: e.code, query: e.query, generation: e.generation } }
    case "settled":
      return { ...s, saving: false }
    case "dismissed":
      return { ...s, generation: s.generation + 1 }
  }
}
