import type { Database } from "./database"
import { persistentStore } from "./persistentStore"
import { derived, type ReadonlyStore } from "./store"

const ID = "previous"

interface Saved {
  id: typeof ID
  address: string
}

/**
 * A rotated wallet's previous account as the last search found it, saved so the feed and the bell
 * know it from the session's first frame rather than once the next search answers.
 */
export interface SavedPreviousAccount {
  /** Undefined until the read lands, and for an account with none. */
  readonly address: ReadonlyStore<string | undefined>
  /** Undefined forgets it. */
  save(address: string | undefined): Promise<void>
}

export function createSavedPreviousAccount(db: Database): SavedPreviousAccount {
  const store = persistentStore<Saved>(db, {
    prefix: "acct/previousAccount",
    version: 1,
    id: (saved) => saved.id,
    load: "all",
  })
  return {
    address: derived([store.view], (view) => view.records[0]?.address),
    async save(address) {
      if (address) {
        await store.apply(ID, (saved) =>
          saved?.address === address ? undefined : { id: ID, address },
        )
      } else if (await store.get(ID)) {
        await store.remove(ID)
      }
    },
  }
}
