// The account's contact book, as the app lists and changes it: the people a tag names on this
// rollup. The web wallet's Ethereum-wallet contacts and pending connections have no page here.
import { WalletError } from "@obsidion/core/errors"
import {
  createContactsByL2,
  derived,
  loadRecords,
  persistentStore,
  recentContacts,
  selectContactDirectory,
  type ContactRow,
  type Contacts,
  type Database,
  type ReadonlyStore,
  type RecordSet,
  type RegistryTagResolution,
  type StoredContact,
  type Transaction,
} from "@obsidion/front-core"
import type { EngineContacts, EngineRequests } from "../protocol"

/** Send's Recent, the longest list of them the app shows. */
const RECENT = 4

type Requests = {
  [M in "addContact" | "renameContact" | "removeContact"]: (
    params: EngineRequests[M]["params"],
  ) => Promise<EngineRequests[M]["result"]>
}

export interface AccountContacts extends Requests {
  list: ReadonlyStore<EngineContacts>
}

export interface ContactsDeps {
  book: Contacts
  /** The account's transfers, which rank the recent contacts. */
  transactions: ReadonlyStore<RecordSet<Transaction>>
  /** A registry read over a fresh manifest: what a save commits to. */
  resolveFresh(tag: string): Promise<RegistryTagResolution>
}

const isL2 = (entry: StoredContact) => (entry.addressKind ?? "aztec-l2") === "aztec-l2"

/** Where the page kept the names its scan verified, before it had a contact book. */
const VERIFIED_NAMES = "acct/names"

/** Files those people in the book, as the scan files a sender, then drops the store. */
export async function adoptVerifiedNames(db: Database, book: Contacts): Promise<void> {
  if (!(await db.range(`${VERIFIED_NAMES}/`, { limit: 1 })).length) return
  const names = persistentStore<ContactRow>(db, {
    prefix: VERIFIED_NAMES,
    version: 1,
    id: (row) => row.address,
    load: "all",
  })
  const file = createContactsByL2(book)
  for (const row of await loadRecords(names.view)) {
    await file.registerL2({ tag: row.tag, l2Address: row.address })
    await names.remove(row.address)
  }
}

export function openContacts({ book, transactions, resolveFresh }: ContactsDeps): AccountContacts {
  const list = derived(
    [book.view, transactions] as const,
    (saved, transfers): EngineContacts => {
      const { contacts, hydrated } = selectContactDirectory(saved)
      const people = contacts.filter((row) => row.addressKind === "aztec-l2")
      const sources = { hydrated: transfers.loaded, transactions: transfers.records }
      return {
        all: people.map(({ tag, name, address, autoAdded }) => ({
          tag,
          name,
          address,
          ...(autoAdded && { autoAdded: true as const }),
        })),
        recent: recentContacts(people, sources, RECENT).map(({ tag }) => tag),
        complete: hydrated && transfers.loaded,
      }
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )

  const entryOf = async (tag: string) => {
    const entry = (await book.all()).find((e) => e.tag === tag && isL2(e))
    if (!entry) throw new WalletError("contact.unavailable", `no contact is named ${tag}`)
    return entry
  }

  return {
    list,
    async addContact({ tag, address }) {
      const fresh = await resolveFresh(tag)
      if (fresh.status !== "resolved" || fresh.l2Address !== address) return "changed"
      // Adding someone the wallet filed from a transfer approves that row.
      if ((await book.all()).some((e) => e.tag === tag && !e.autoAdded)) return "added"
      await book.addEntry({ name: tag, tag, address })
      return "added"
    },
    async renameContact({ tag, name }) {
      const entry = await entryOf(tag)
      await book.modifyEntry({ ...entry, name: name.trim() || tag }, entry)
      return null
    },
    async removeContact({ tag }) {
      await book.removeEntry(await entryOf(tag))
      return null
    },
  }
}
