/** A contact visit's lookup: what the book held for the contact, and the Registry's answer when it held nobody. */
import type { Contact } from "@obsidion/front-core/headless"

export interface ContactLookupState {
  /** What the book held at the visit's first read of it: undefined until the book loads. */
  first?: Contact | null
  /** The Registry's answer for a contact the book didn't hold: undefined while it is asked. */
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
