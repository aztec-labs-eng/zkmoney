import {
  memoryStore,
  selectContactDirectory,
  type ReadonlyStore,
  type RecordSet,
  type StoredContact,
} from "@obsidion/front-core/headless"
import { notUpgradedTags } from "./notUpgradedTags"
import {
  contactListTransition,
  type ContactListEvent,
  type ContactListState,
} from "./contactListTransition"

type Book = ReadonlyStore<RecordSet<StoredContact>>

export interface ContactListDeps {
  book: Book
  notUpgraded(tags: readonly string[]): Promise<string[]>
}

export function contactListFlowDeps(
  session: Parameters<typeof notUpgradedTags>[0],
  book: Book,
): ContactListDeps {
  return { book, notUpgraded: (tags) => notUpgradedTags(session, tags) }
}

export function openContactListFlow(deps: ContactListDeps) {
  const state = memoryStore<ContactListState>({ notUpgraded: new Set() })
  const dispatch = (event: ContactListEvent) => state.set(contactListTransition(state.get(), event))

  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      let reading: string | undefined
      const follow = () => {
        const key = l2TagSet(deps.book.get())
        if (key === reading) return
        reading = key
        if (!key) return
        void deps.notUpgraded(key.split("\n")).then((notUpgraded) => {
          if (!signal.aborted && reading === key) dispatch({ type: "read", notUpgraded })
        })
      }
      follow()
      const stop = deps.book.subscribe(follow)
      signal.addEventListener("abort", stop, { once: true })
    },
  }
}

function l2TagSet(book: RecordSet<StoredContact>): string {
  const tags = selectContactDirectory(book)
    .contacts.filter((c) => c.addressKind === "aztec-l2")
    .map((c) => c.tag.toLowerCase())
  return [...new Set(tags)].sort().join("\n")
}
