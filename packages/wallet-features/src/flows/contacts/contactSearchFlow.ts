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

export interface SavedContact {
  tag: string
  address: string
}

type Book = Pick<Contacts, "all" | "addEntry">

export interface ContactSearchDeps {
  resolveFresh(tag: string): Promise<RegistryTagResolution>
  contacts(): Book
  probes: Query<[string, string | undefined], NameProbe>
}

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
    probe: (tag: string) => deps.probes(tag, undefined),
    start(signal: AbortSignal) {
      shown = signal
    },

    cancel() {
      dispatch({ type: "dismissed" })
    },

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

async function saveContact(book: Book, tag: string, address: string) {
  const saved = (await book.all()).find((e) => e.tag === tag)
  if (saved) return { tag, address: saved.address }
  const added = await addContact(book, tag, address, undefined, undefined, tag)
  return added.success ? { tag, address } : undefined
}

export type ContactSearchFlow = ReturnType<typeof openContactSearchFlow>
