import type { Contact } from "@obsidion/front-core/headless"

export interface ContactLookupState {
  first?: Contact | null
  unsaved?: Contact | null
  lookingUp: boolean
  lookupFailed: boolean
}

export type ContactLookupEvent =
  | { type: "held"; contact: Contact | null }
  | { type: "lookingUp" }
  | { type: "found"; contact: Contact | null }
  | { type: "failed" }

export function contactLookupTransition(
  s: ContactLookupState,
  e: ContactLookupEvent,
): ContactLookupState {
  switch (e.type) {
    case "held":
      return s.first === undefined ? { ...s, first: e.contact } : s
    case "lookingUp":
      return { ...s, lookingUp: true }
    case "found":
      return { ...s, unsaved: e.contact, lookingUp: false }
    case "failed":
      return { ...s, unsaved: null, lookingUp: false, lookupFailed: true }
  }
}
