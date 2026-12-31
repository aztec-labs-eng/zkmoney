// The account's contact book, as the app lists and changes it: the people a tag names on this
// rollup, and the Ethereum wallets the account used. Pending connections have no page here.
import { WalletError } from "@obsidion/core/errors"
import {
  derived,
  isPaymentContactEntry,
  isUserLabel,
  recentContacts,
  selectContactDirectory,
  type Contacts,
  type ReadonlyStore,
  type RecordSet,
  type RegistryTagResolution,
  type StoredContact,
  type Transaction,
  updateSavedL1WalletContact,
} from "@obsidion/front-core/headless"
import type { EngineContacts, EngineRequests } from "../protocol"

/** Send's Recent, the longest list of them the app shows. */
const RECENT = 4

type Requests = {
  [M in "addContact" | "renameContact" | "removeContact" | "renameL1Wallet"]: (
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

const lastUsed = (entry: StoredContact) => entry.l1Wallet?.lastUsedAt ?? 0
/** A wallet the app lists: an Ethereum row the user has not removed. */
const isL1Wallet = (entry: StoredContact) =>
  entry.addressKind === "ethereum-l1" && isPaymentContactEntry(entry)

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
        l1Wallets: saved.records
          .filter(isL1Wallet)
          .sort((a, b) => lastUsed(b) - lastUsed(a))
          .map(({ address, name }) => ({ address, ...(isUserLabel(name) && { name }) })),
        recent: recentContacts(people, sources, RECENT).flatMap(({ tag }) => (tag ? [tag] : [])),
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
    async renameL1Wallet({ address, name }) {
      const entry = (await book.all()).find(
        (e) => isL1Wallet(e) && e.address.toLowerCase() === address.toLowerCase(),
      )
      // A wallet known only from its activity gets its row on its first rename.
      const saved = entry?.address ?? address
      await updateSavedL1WalletContact(book, {
        originalAddress: saved,
        address: saved,
        provider: entry?.l1Wallet?.provider ?? "manual",
        name,
      })
      return null
    },
  }
}
