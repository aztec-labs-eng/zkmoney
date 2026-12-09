/**
 * The contact search's save: it adds the contact a typed @tag found, once a fresh manifest still
 * confirms the address the search showed. The view builds it once per mount and hands it to
 * `useInlineContactSearch`, which reads the Registry and the claim server through their Queries.
 */
import {
  accountContacts,
  memoryStore,
  nameProbes,
  normalizeTag,
  type Contacts,
  type InlineResolveResult,
  type NameProbe,
  type Page,
  type ProbePage,
  type Query,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import { freshResolutionConfirms } from "../../contacts/contactsView"
import { resolveTagForCommit } from "./registryResolution"
import { addContact } from "./unsavedContact"
import {
  contactSearchTransition,
  type ContactSaveFailure,
  type ContactSearchEvent,
  type ContactSearchState,
} from "./contactSearchTransition"

/** The contact a save added, or found already saved. */
export interface SavedContact {
  tag: string
  address: string
}

type Book = Pick<Contacts, "all" | "addEntry">

export interface ContactSearchDeps {
  /** The tag's resolution over a fresh manifest. */
  resolveFresh(tag: string): Promise<RegistryTagResolution>
  /** The account's contact book. */
  contacts(): Book
  /** The claim server's answer for a tag and grant. */
  probes: Query<[string, string | undefined], NameProbe>
}

/** The flow's services from the session it runs in. */
export function contactSearchFlowDeps(session: {
  page: Page & ProbePage
  contacts: Contacts | null
}): ContactSearchDeps {
  return {
    resolveFresh: (tag) => resolveTagForCommit(session.page, tag),
    contacts: () => accountContacts(session),
    probes: nameProbes(session.page),
  }
}

/** What the flow reads from the latest render. */
export interface ContactSearchInputs {
  query: string
}

export function openContactSearchFlow(deps: ContactSearchDeps, latest: () => ContactSearchInputs) {
  const state = memoryStore<ContactSearchState>({ generation: 0, saving: false })
  const s = () => state.get()
  const dispatch = (event: ContactSearchEvent) => state.set(contactSearchTransition(s(), event))
  let shown: AbortSignal | undefined

  return {
    state: state.readonly,
    /** The claim server's answer for a tag the Registry doesn't know. */
    probe: (tag: string) => deps.probes(tag, undefined),
    start(signal: AbortSignal) {
      shown = signal
    },

    /** Drops the save on its way: it adds nothing. */
    cancel() {
      dispatch({ type: "dismissed" })
    },

    /**
     * Saves `tag` at the address `found` showed, one save at a time. It adds nothing if, when the
     * fresh read lands, the field holds another query, was dismissed or the view has gone. An edit
     * that types the same query back by then still saves: the contact matches the field. "changed":
     * the Registry moved on since `found`, so the search reads the tag again.
     */
    async save(
      tag: string,
      found: InlineResolveResult | null,
    ): Promise<SavedContact | "changed" | null> {
      const { query } = latest()
      if (s().saving || normalizeTag(query) !== tag) return null
      const { generation } = s()
      const live = () =>
        !!shown && !shown.aborted && s().generation === generation && latest().query === query
      const fail = (code: ContactSaveFailure) =>
        dispatch({ type: "failed", code, query, generation })
      dispatch({ type: "saving" })
      try {
        let fresh: RegistryTagResolution
        try {
          fresh = await deps.resolveFresh(tag)
        } catch {
          if (live()) fail("contact.unverified")
          return null
        }
        if (!live()) return null
        if (fresh.status !== "resolved" || !freshResolutionConfirms(found, tag, fresh)) {
          fail("contact.changed")
          return "changed"
        }
        try {
          const saved = await saveContact(deps.contacts(), tag, fresh.l2Address)
          if (saved) return saved
          fail("contact.unsaved")
        } catch {
          fail("contact.unsaved")
        }
        return null
      } finally {
        dispatch({ type: "settled" })
      }
    },
  }
}

/** The contact `tag` names in the book, else the one the add saves; undefined if the book refuses it. */
async function saveContact(book: Book, tag: string, address: string) {
  // Already saved, a row the payment directory hides included: the caller opens it either way.
  const saved = (await book.all()).find((e) => e.tag === tag)
  if (saved) return { tag, address: saved.address }
  const added = await addContact(book, tag, address, undefined, undefined, tag)
  return added.success ? { tag, address } : undefined
}

export type ContactSearchFlow = ReturnType<typeof openContactSearchFlow>
