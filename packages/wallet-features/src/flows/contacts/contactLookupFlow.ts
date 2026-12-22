import {
  memoryStore,
  type Contact,
  type ReadonlyStore,
  type RecordSet,
  type Session,
  type StoredContact,
} from "@obsidion/front-core/headless"
import { findContactEntry } from "../../contacts/contactsView"
import { lookUpUnsavedContact } from "./unsavedContact"
import {
  contactLookupTransition,
  type ContactLookupEvent,
  type ContactLookupState,
} from "./contactLookupTransition"

type Book = ReadonlyStore<RecordSet<StoredContact>>

export interface ContactLookupDeps {
  book: Book
  idOrTag: string
  lookUp(): Promise<Contact | null>
}

export function contactLookupFlowDeps(
  session: Parameters<typeof lookUpUnsavedContact>[0] & Pick<Session, "identity">,
  book: Book,
  idOrTag: string,
): ContactLookupDeps {
  return {
    book,
    idOrTag,
    lookUp: () => lookUpUnsavedContact(session, idOrTag, session.identity.get().value?.handle),
  }
}

export function openContactLookupFlow(deps: ContactLookupDeps) {
  const state = memoryStore<ContactLookupState>({ lookingUp: false, lookupFailed: false })
  const s = () => state.get()
  const dispatch = (event: ContactLookupEvent) => state.set(contactLookupTransition(s(), event))

  const lookUp = (signal: AbortSignal) => {
    if (s().first !== null || s().unsaved !== undefined) return
    dispatch({ type: "lookingUp" })
    deps.lookUp().then(
      (contact) => {
        if (!signal.aborted) dispatch({ type: "found", contact })
      },
      (e: unknown) => {
        console.warn(e)
        if (!signal.aborted) dispatch({ type: "failed" })
      },
    )
  }

  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      const held = () => {
        const book = deps.book.get()
        if (!book.loaded) return false
        dispatch({ type: "held", contact: findContactEntry(book.records, deps.idOrTag) ?? null })
        return true
      }
      if (held()) return lookUp(signal)
      const stop = deps.book.subscribe(() => {
        if (!held()) return
        stop()
        lookUp(signal)
      })
      signal.addEventListener("abort", stop, { once: true })
    },
  }
}

export type ContactLookupFlow = ReturnType<typeof openContactLookupFlow>
