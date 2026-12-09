import {
  loadRecords,
  normalizeTag,
  toFailure,
  WalletError,
  type Contact,
  type Contacts,
  type Failure,
  type Transaction,
  type Page,
  type ReadonlyStore,
  type RecordSet,
  type Session,
} from "@obsidion/front-core/headless"
import { resolveTagForCommit, resolveTagViaRegistry } from "./registryResolution"

/**
 * A registered tag opened from search but not saved. The contact page and its Send and Request
 * rails run on it; nothing is written until the user taps Add contact.
 */
export function unsavedContact(tag: string, l2Address: string): Contact {
  return { name: tag, tag, address: l2Address, addressKind: "aztec-l2" }
}

/** The L2 address the user's own transfers with this tag recorded, if any. */
export function pastAddressOf(
  tag: string,
  transactions: readonly Transaction[],
): string | undefined {
  const sameTag = (raw?: string) => !!raw && normalizeTag(raw) === tag
  for (const tx of transactions) {
    if (!("token" in tx) || !tx.token) continue
    if (tx.action === "send" && "toTag" in tx && sameTag(tx.toTag) && tx.to) return tx.to
    if (tx.action === "receive" && "from" in tx && sameTag(tx.from) && tx.senderL2Address)
      return tx.senderL2Address
  }
  return undefined
}

/**
 * The unsaved contact a route names, or null when it is not someone else's registered tag. A tag
 * still on an older zk.money opens at the address its past transfers used, so its history shows.
 */
export async function lookUpUnsavedContact(
  session: Pick<Session, "transfers"> & {
    page: Page
    reads: { transfers: ReadonlyStore<RecordSet<Transaction>> }
  },
  idOrTag: string,
  self: string | undefined,
): Promise<Contact | null> {
  const tag = normalizeTag(idOrTag)
  if (!tag || (self && normalizeTag(self) === tag)) return null
  try {
    const resolution = await resolveTagViaRegistry(session.page, tag)
    if (resolution.status === "resolved") return unsavedContact(tag, resolution.l2Address)
    if (resolution.status === "notFound") return null
    const { transfers, reads } = session
    // This device's own sends are their operations, beside the chain's rows.
    const rows = [
      ...(await loadRecords(transfers.where("peer", tag))),
      ...(await loadRecords(reads.transfers)),
    ]
    const oldestFirst = rows.sort((a, b) => a.timestamp - b.timestamp)
    return unsavedContact(tag, pastAddressOf(tag, oldestFirst) ?? "")
  } catch (e) {
    if (e instanceof WalletError && e.code === "name.invalid") return null
    throw e
  }
}

/** Write-through for the shared add-contact hooks over the contact book. */
export async function addContact(
  contacts: Pick<Contacts, "addEntry">,
  name: string,
  address: string,
  email?: string,
  verified?: boolean,
  tag?: string,
): Promise<{ success: true } | { success: false; failure: Failure }> {
  try {
    await contacts.addEntry({ name, address, email, verified, tag })
    return { success: true }
  } catch (e) {
    return { success: false, failure: toFailure(e, "contact.unsaved") }
  }
}

/**
 * Save an unsaved contact, but only the address the page showed and a fresh manifest still
 * confirms. "changed" means the registry moved on since the page resolved it.
 */
export async function saveUnsavedContact(
  session: { page: Page },
  contacts: Pick<Contacts, "all" | "addEntry">,
  contact: Contact,
): Promise<"added" | "changed"> {
  const tag = contact.tag
  if (!tag) return "changed"
  const fresh = await resolveTagForCommit(session.page, tag)
  if (fresh.status !== "resolved" || fresh.l2Address !== contact.address) return "changed"
  const entries = await contacts.all()
  // A row the wallet added is approved by the add below.
  if (entries.some((e) => e.tag === tag && !e.autoAdded)) return "added"
  const saved = await addContact(contacts, tag, contact.address, undefined, undefined, tag)
  if (!saved.success) throw new WalletError(saved.failure.code, saved.failure.detail)
  return "added"
}
