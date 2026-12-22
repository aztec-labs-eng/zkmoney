import { isZeroAddress } from "../../utils/validate"
import { logger } from "../../utils/logger"
import { migrateContacts, legacyBook, CONTACT_STORAGE_KEY } from "../../storageMigrations/contacts"
import type { Database, Write } from "../store/database"
import { WalletError } from "../errors"
import {
  decodeRecord,
  loadRecords,
  persistentStore,
  timeKey,
  type RecordSet,
} from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

export type AddressKind = "aztec-l2" | "ethereum-l1" | "pending-handshake"

export type L1WalletContactProvenance = "deposit-attested" | "saved-recipient"

export type ContactProvenance = "qr-scan"

export interface ContactAvatar {
  type: "image" | "gradient" | "initials"
  url?: string
  colorHex?: [string, string]
}

export interface ContactL1Wallet {
  provider: string
  walletId?: string
  walletName?: string
  imageUrl?: string
  provenance: L1WalletContactProvenance
  userLabeled?: boolean
  replacedAddresses?: string[]
  deletedAt?: number
  lastUsedAt?: number
}

export interface Contact {
  name: string
  address: string
  addressKind?: AddressKind
  tag?: string
  email?: string
  verified?: boolean
  provenance?: ContactProvenance
  autoAdded?: boolean
  retiredAddresses?: string[]
  avatar?: ContactAvatar
  l1Wallet?: ContactL1Wallet
}

export interface ContactIdentity {
  address: string
  addressKind?: AddressKind
  provider?: string
}

export interface UpsertL1WalletContactInput {
  name: string
  address: string
  provider: string
  walletId?: string
  walletName?: string
  imageUrl?: string
  provenance: L1WalletContactProvenance
  userLabeled?: boolean
  avatar?: ContactAvatar
  lastUsedAt?: number
}

export interface UpdateL1WalletContactInput {
  originalAddress: string
  provider: string
  name: string
  address: string
}

const normalizeName = (name: string): string => name.trim().replace(/\s+/g, "").toLowerCase()
const normalizeAddress = (address: string): string => address.toLowerCase()
const addressKindOf = (entry: Contact): AddressKind => entry.addressKind ?? "aztec-l2"

const UNKNOWN_PROVIDER_SLUG = "unknown"
const GENERIC_L1_PROVIDERS: ReadonlySet<string> = new Set(["", UNKNOWN_PROVIDER_SLUG, "manual"])
const isGenericProvider = (provider: string | undefined): boolean =>
  !provider || GENERIC_L1_PROVIDERS.has(provider)

export const UNLABELED_L1_NAME = "External Wallet"
export const isUserLabel = (name: string | null | undefined): boolean =>
  !!name && name.trim().length > 0 && name.trim() !== UNLABELED_L1_NAME

export const l1WalletProvidersMatch = (a: string | undefined, b: string | undefined): boolean =>
  isGenericProvider(a) || isGenericProvider(b) || a === b

const sameL1WalletIdentity = (a: Contact, b: Contact): boolean => {
  if (addressKindOf(a) !== "ethereum-l1" || addressKindOf(b) !== "ethereum-l1") return false
  if (normalizeAddress(a.address) !== normalizeAddress(b.address)) return false
  return l1WalletProvidersMatch(a.l1Wallet?.provider, b.l1Wallet?.provider)
}

const hasUserLabel = (contact: Contact): boolean => {
  if (!isUserLabel(contact.name)) return false
  return (
    contact.l1Wallet?.userLabeled === true || contact.l1Wallet?.provenance === "saved-recipient"
  )
}

const isDeletedL1 = (contact: Contact): boolean => contact.l1Wallet?.deletedAt !== undefined

const mergeL1Name = (existing: Contact, incoming: Contact): string => {
  const exUserLabel = hasUserLabel(existing)
  const inUserLabel = hasUserLabel(incoming)
  if (inUserLabel) return incoming.name
  if (exUserLabel) return existing.name
  if (isUserLabel(incoming.name)) return incoming.name
  if (isUserLabel(existing.name)) return existing.name
  return incoming.name || existing.name
}

const mergeProvider = (existing: string | undefined, incoming: string | undefined): string => {
  if (!isGenericProvider(incoming)) return incoming as string
  if (!isGenericProvider(existing)) return existing as string
  return UNKNOWN_PROVIDER_SLUG
}

const mergeL1Contacts = <C extends Contact>(existing: C, incoming: Contact): C => {
  const ew = existing.l1Wallet
  const iw = incoming.l1Wallet
  const replacedAddresses = [
    ...new Set([...(ew?.replacedAddresses ?? []), ...(iw?.replacedAddresses ?? [])]),
  ]
  const lastUsedAt = Math.max(ew?.lastUsedAt ?? 0, iw?.lastUsedAt ?? 0)
  const deletedAt = Math.max(ew?.deletedAt ?? 0, iw?.deletedAt ?? 0)
  return {
    ...existing,
    name: mergeL1Name(existing, incoming),
    address: incoming.address,
    addressKind: "ethereum-l1",
    avatar: incoming.avatar ?? existing.avatar,
    l1Wallet: {
      provider: mergeProvider(ew?.provider, iw?.provider),
      walletId: iw?.walletId ?? ew?.walletId,
      walletName: iw?.walletName ?? ew?.walletName,
      imageUrl: iw?.imageUrl ?? ew?.imageUrl,
      provenance: strongerProvenance(ew?.provenance, iw?.provenance ?? "saved-recipient"),
      userLabeled: ew?.userLabeled || iw?.userLabeled || undefined,
      replacedAddresses: replacedAddresses.length > 0 ? replacedAddresses : undefined,
      deletedAt: deletedAt > 0 && deletedAt >= lastUsedAt ? deletedAt : undefined,
      lastUsedAt,
    },
  }
}

export const reconcileL1Duplicates = <C extends Contact>(entries: readonly C[]): C[] => {
  const result: C[] = []
  for (const entry of entries) {
    if (addressKindOf(entry) !== "ethereum-l1") {
      result.push(entry)
      continue
    }
    const existingIndex = result.findIndex((e) => sameL1WalletIdentity(e, entry))
    if (existingIndex === -1) {
      result.push(entry)
    } else {
      result[existingIndex] = mergeL1Contacts(result[existingIndex], entry)
    }
  }
  return result
}

const sameAddressIdentity = (a: Contact, b: Contact): boolean => {
  const kindA = addressKindOf(a)
  const kindB = addressKindOf(b)
  if (kindA !== kindB) return false
  if (kindA === "ethereum-l1") return sameL1WalletIdentity(a, b)
  return normalizeAddress(a.address) === normalizeAddress(b.address)
}

const sameTag = (a: Contact, b: Contact): boolean =>
  !!a.tag && !!b.tag && a.tag.toLowerCase() === b.tag.toLowerCase()

const withoutAutoAdded = <C extends Contact>(entry: C): C => {
  const approved = { ...entry }
  delete approved.autoAdded
  return approved
}

const collidesIdentity = (a: Contact, b: Contact): boolean => {
  if (sameAddressIdentity(a, b)) return true
  if (a.tag && b.tag && a.tag === b.tag) return true
  return normalizeName(a.name) === normalizeName(b.name)
}

const matchesIdentity = (entry: Contact, target: ContactIdentity): boolean => {
  const targetKind = target.addressKind ?? "aztec-l2"
  if (addressKindOf(entry) !== targetKind) return false
  if (targetKind === "ethereum-l1") {
    if (!l1WalletProvidersMatch(entry.l1Wallet?.provider, target.provider)) return false
  }
  return normalizeAddress(entry.address) === normalizeAddress(target.address)
}

const strongerProvenance = (
  current: L1WalletContactProvenance | undefined,
  incoming: L1WalletContactProvenance,
): L1WalletContactProvenance => {
  if (current === "deposit-attested" || incoming === "deposit-attested") return "deposit-attested"
  return incoming
}

export type StoredContact = Contact & { id: string }

type Changed<T> = [book: StoredContact[], result: T]

export function contactIds(book: readonly StoredContact[], now: number): () => string {
  const last = book.at(-1)
  let next = Math.max(now, last ? Number(last.id.slice(0, 16)) + 1 : 0)
  return () => timeKey(next++)
}

const added = (entry: Contact, id: () => string): StoredContact => ({ ...entry, id: id() })
const replacing = (held: StoredContact, entry: Contact): StoredContact => ({
  ...entry,
  id: held.id,
})

export function isValidContact(value: unknown): value is Contact {
  if (value === null || typeof value !== "object") return false
  const v = value as Record<string, unknown>
  if (typeof v.name !== "string" || typeof v.address !== "string") return false
  if (v.name.length === 0) return false
  if (v.tag !== undefined && typeof v.tag !== "string") return false
  if (v.email !== undefined && typeof v.email !== "string") return false
  if (v.verified !== undefined && typeof v.verified !== "boolean") return false
  if (v.provenance !== undefined && v.provenance !== "qr-scan") return false
  if (v.autoAdded !== undefined && typeof v.autoAdded !== "boolean") return false
  if (
    v.retiredAddresses !== undefined &&
    (!Array.isArray(v.retiredAddresses) || v.retiredAddresses.some((a) => typeof a !== "string"))
  ) {
    return false
  }

  const addressKind = v.addressKind
  if (
    addressKind !== undefined &&
    addressKind !== "aztec-l2" &&
    addressKind !== "ethereum-l1" &&
    addressKind !== "pending-handshake"
  ) {
    return false
  }
  if (addressKind === "pending-handshake" && v.provenance !== "qr-scan") return false

  if (v.avatar !== undefined && !isValidAvatar(v.avatar)) return false

  const l1Wallet = v.l1Wallet
  if (l1Wallet !== undefined) {
    if (!isValidL1Wallet(l1Wallet)) return false
  } else if (addressKind === "ethereum-l1") {
    return false
  }

  return true
}

function isValidAvatar(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false
  const v = value as Record<string, unknown>
  if (v.type !== "image" && v.type !== "gradient" && v.type !== "initials") return false
  if (v.url !== undefined && typeof v.url !== "string") return false
  if (v.colorHex !== undefined) {
    if (!Array.isArray(v.colorHex) || v.colorHex.length !== 2) return false
    if (typeof v.colorHex[0] !== "string" || typeof v.colorHex[1] !== "string") return false
  }
  return true
}

function isValidL1Wallet(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false
  const v = value as Record<string, unknown>
  if (typeof v.provider !== "string" || v.provider.length === 0) return false
  if (v.provenance !== "deposit-attested" && v.provenance !== "saved-recipient") return false
  if (v.walletId !== undefined && typeof v.walletId !== "string") return false
  if (v.walletName !== undefined && typeof v.walletName !== "string") return false
  if (v.imageUrl !== undefined && typeof v.imageUrl !== "string") return false
  if (v.userLabeled !== undefined && typeof v.userLabeled !== "boolean") return false
  if (v.replacedAddresses !== undefined) {
    if (!Array.isArray(v.replacedAddresses)) return false
    if (v.replacedAddresses.some((address) => typeof address !== "string")) return false
  }
  if (v.deletedAt !== undefined && typeof v.deletedAt !== "number") return false
  if (v.lastUsedAt !== undefined && typeof v.lastUsedAt !== "number") return false
  return true
}

function autoAddedIndex(book: readonly Contact[], entry: Contact): number {
  if (entry.autoAdded) return -1
  return book.findIndex((e) => e.autoAdded && sameAddressIdentity(e, entry))
}

function validateDuplicateEntry(book: readonly Contact[], entry: Contact, exclude?: Contact): void {
  const others = book.filter((e) => e !== exclude)
  if (others.some((e) => sameAddressIdentity(e, entry))) {
    throw new WalletError("contact.duplicate", "Duplicate entry - address")
  }
  if (entry.tag && others.some((e) => e.tag === entry.tag)) {
    throw new WalletError("contact.duplicate", "Duplicate entry - tag")
  }
  if (entry.email && others.some((e) => e.email === entry.email)) {
    throw new WalletError("contact.duplicate", "Duplicate entry - email")
  }
  validateDuplicateName(book, entry.name, exclude)
}

function validateDuplicateName(book: readonly Contact[], name: string, exclude?: Contact): void {
  const normalized = normalizeName(name)
  if (book.some((e) => normalizeName(e.name) === normalized && e !== exclude)) {
    throw new WalletError("contact.nameTaken", "Duplicate entry - name")
  }
}

export function addEntry(
  book: readonly StoredContact[],
  entry: Contact,
  id: () => string,
): Changed<void> {
  const next = [...book]
  const index = autoAddedIndex(next, entry)
  if (index === -1) {
    validateDuplicateEntry(next, entry)
    next.push(added(entry, id))
  } else if (sameTag(next[index], entry)) {
    next[index] = withoutAutoAdded(next[index])
  } else {
    validateDuplicateEntry(next, entry, next[index])
    next[index] = replacing(next[index], entry)
  }
  return [next, undefined]
}

export function addEntries(
  book: readonly StoredContact[],
  entries: readonly Contact[],
  id: () => string,
): Changed<void> {
  for (const entry of entries) validateDuplicateEntry(book, entry)
  return [[...book, ...entries.map((entry) => added(entry, id))], undefined]
}

export function importContacts(
  book: readonly StoredContact[],
  entries: readonly unknown[],
  id: () => string,
): Changed<number> {
  const next = [...book]
  let count = 0
  for (const candidate of entries) {
    if (!isValidContact(candidate)) continue
    const heldIndex = next.findIndex((e) => sameTag(e, candidate))
    if (heldIndex !== -1) {
      next[heldIndex] = withRetiredAddresses(next[heldIndex], candidate)
      continue
    }
    if (next.some((e) => sameAddressIdentity(e, candidate))) continue
    const taken = (name: string) => next.some((e) => normalizeName(e.name) === normalizeName(name))
    let entry = candidate
    if (addressKindOf(entry) !== "ethereum-l1" && taken(entry.name)) {
      if (!entry.tag || taken(entry.tag)) continue
      entry = { ...entry, name: entry.tag }
    }
    next.push(added(entry, id))
    count++
  }
  return [next, count]
}

function withRetiredAddresses(held: StoredContact, from: Contact): StoredContact {
  if (addressKindOf(held) !== "aztec-l2" || addressKindOf(from) !== "aztec-l2") return held
  if (!tagVouched(from)) return held
  const known = new Set([held.address, ...(held.retiredAddresses ?? [])].map(normalizeAddress))
  const fresh: string[] = []
  for (const address of [from.address, ...(from.retiredAddresses ?? [])]) {
    if (known.has(normalizeAddress(address))) continue
    known.add(normalizeAddress(address))
    fresh.push(address)
  }
  if (fresh.length === 0) return held
  return { ...held, retiredAddresses: [...(held.retiredAddresses ?? []), ...fresh] }
}

export function tagVouched(contact: Contact): boolean {
  return contact.provenance !== "qr-scan" || contact.verified === true
}

export function updateL2Address(
  book: readonly StoredContact[],
  tag: string,
  l2Address: string,
): Changed<string[]> {
  const needle = tag.toLowerCase()
  const index = book.findIndex(
    (e) => addressKindOf(e) === "aztec-l2" && e.tag?.toLowerCase() === needle,
  )
  if (index === -1) return [[...book], []]
  const held = book[index]
  const address = normalizeAddress(l2Address)
  const moves = normalizeAddress(held.address) !== address
  if (
    moves &&
    book.some((e) => addressKindOf(e) === "aztec-l2" && normalizeAddress(e.address) === address)
  )
    return [[...book], []]
  const next = [...book]
  if (!tagVouched(held)) {
    const { retiredAddresses = [], ...kept } = held
    next[index] = { ...kept, address: moves ? l2Address : held.address, verified: true }
    const dropped = [held.address, ...retiredAddresses]
    return [next, dropped.filter((a) => normalizeAddress(a) !== address)]
  }
  if (moves) {
    next[index] = {
      ...held,
      address: l2Address,
      retiredAddresses: [...(held.retiredAddresses ?? []), held.address],
    }
  }
  return [next, []]
}

export function upsertL1WalletContact(
  book: readonly StoredContact[],
  input: UpsertL1WalletContactInput,
  now: number,
  id: () => string,
): Changed<Contact> {
  const incoming: Contact = {
    name: input.name,
    address: input.address,
    addressKind: "ethereum-l1",
    avatar: input.avatar ?? (input.imageUrl ? { type: "image", url: input.imageUrl } : undefined),
    l1Wallet: {
      provider: input.provider,
      walletId: input.walletId,
      walletName: input.walletName,
      imageUrl: input.imageUrl,
      provenance: input.provenance,
      userLabeled: input.userLabeled,
      lastUsedAt: input.lastUsedAt ?? now,
    },
  }
  const next = [...book]
  const existingIndex = next.findIndex((entry) => sameL1WalletIdentity(entry, incoming))
  if (existingIndex === -1) {
    next.push(added(incoming, id))
    return [next, incoming]
  }
  const merged = mergeL1Contacts(next[existingIndex], incoming)
  next[existingIndex] = merged
  return [next, merged]
}

export function upsertL1WalletContacts(
  book: readonly StoredContact[],
  inputs: readonly UpsertL1WalletContactInput[],
  now: number,
  id: () => string,
): Changed<number> {
  const replaced = new Set(
    book.flatMap((entry) =>
      addressKindOf(entry) === "ethereum-l1"
        ? (entry.l1Wallet?.replacedAddresses ?? []).map(normalizeAddress)
        : [],
    ),
  )
  let next = [...book]
  let applied = 0
  for (const input of inputs) {
    if (replaced.has(normalizeAddress(input.address))) continue
    ;[next] = upsertL1WalletContact(next, input, now, id)
    applied++
  }
  return [next, applied]
}

export function nameUnlabeledL1Contact(
  book: readonly StoredContact[],
  identity: { address: string; provider: string },
  name: string,
): Changed<boolean> {
  const probe: Contact = {
    name,
    address: identity.address,
    addressKind: "ethereum-l1",
    l1Wallet: { provider: identity.provider, provenance: "saved-recipient" },
  }
  const index = book.findIndex((entry) => sameL1WalletIdentity(entry, probe))
  const entry = book[index]
  if (!entry || isDeletedL1(entry) || isUserLabel(entry.name)) return [[...book], false]
  const next = [...book]
  next[index] = { ...entry, name }
  return [next, true]
}

export function updateL1WalletContact(
  book: readonly StoredContact[],
  input: UpdateL1WalletContactInput,
  now: number,
  id: () => string,
): Changed<Contact> {
  const trimmedName = input.name.trim()
  const name = isUserLabel(trimmedName) ? trimmedName : UNLABELED_L1_NAME
  const userLabeled = isUserLabel(trimmedName) ? true : undefined
  const addressChanged = normalizeAddress(input.originalAddress) !== normalizeAddress(input.address)

  const identity: ContactIdentity = {
    address: input.originalAddress,
    addressKind: "ethereum-l1",
    provider: input.provider,
  }
  const liveIndex = book.findIndex(
    (entry) => matchesIdentity(entry, identity) && !isDeletedL1(entry),
  )
  const index =
    liveIndex !== -1 ? liveIndex : book.findIndex((entry) => matchesIdentity(entry, identity))

  if (index === -1) {
    const created: Contact = {
      name,
      address: input.address,
      addressKind: "ethereum-l1",
      l1Wallet: {
        provider: input.provider,
        provenance: "saved-recipient",
        userLabeled,
        lastUsedAt: now,
      },
    }
    const [kept, absorbed] = absorbDeletedL1Collisions(book, created)
    const replaced = new Set(absorbed)
    if (addressChanged) replaced.add(normalizeAddress(input.originalAddress))
    replaced.delete(normalizeAddress(input.address))
    created.l1Wallet!.replacedAddresses = replaced.size > 0 ? [...replaced] : undefined
    return [[...kept, added(created, id)], created]
  }

  const original = book[index]
  const wallet = original.l1Wallet as ContactL1Wallet
  const replaced = new Set(wallet.replacedAddresses ?? [])
  let next = [...book]
  if (addressChanged) {
    replaced.add(normalizeAddress(original.address))
    const [kept, absorbed] = absorbDeletedL1Collisions(
      book,
      { ...original, address: input.address },
      original,
    )
    next = kept
    for (const address of absorbed) replaced.add(address)
    replaced.delete(normalizeAddress(input.address))
  }
  const updated: StoredContact = {
    ...original,
    name,
    address: input.address,
    l1Wallet: {
      ...wallet,
      userLabeled,
      replacedAddresses: replaced.size > 0 ? [...replaced] : undefined,
      deletedAt: undefined,
    },
  }
  next[next.indexOf(original)] = updated
  return [next, updated]
}

function absorbDeletedL1Collisions(
  book: readonly StoredContact[],
  candidate: Contact,
  exclude?: Contact,
): [kept: StoredContact[], replaced: string[]] {
  const colliders = book.filter(
    (entry) => entry !== exclude && sameL1WalletIdentity(entry, candidate),
  )
  if (colliders.some((entry) => !isDeletedL1(entry))) {
    throw new WalletError("contact.duplicate", "A saved wallet with this address already exists")
  }
  return [
    book.filter((entry) => !colliders.includes(entry)),
    colliders.flatMap((entry) => entry.l1Wallet?.replacedAddresses ?? []),
  ]
}

export function mergeContact(
  book: readonly StoredContact[],
  entry: Contact,
  id: () => string,
): Changed<Contact> {
  const existingIndex = book.findIndex((e) => collidesIdentity(e, entry))
  const existing = existingIndex === -1 ? undefined : book[existingIndex]
  const next = [...book]
  if (existing) {
    if (addressKindOf(existing) === "pending-handshake" && addressKindOf(entry) === "aztec-l2") {
      next[existingIndex] = replacing(existing, entry)
      return [next, entry]
    }
    const index = autoAddedIndex(book, entry)
    if (index !== -1 && sameTag(book[index], entry)) {
      const approved = withoutAutoAdded(book[index])
      next[index] = approved
      return [next, approved]
    }
    return [next, existing]
  }
  next.push(added(entry, id))
  return [next, entry]
}

export function approveContact(
  book: readonly StoredContact[],
  l2Address: string,
): Changed<Contact | undefined> {
  const needle = normalizeAddress(l2Address)
  const index = book.findIndex(
    (e) => e.autoAdded && addressKindOf(e) === "aztec-l2" && normalizeAddress(e.address) === needle,
  )
  if (index === -1) return [[...book], undefined]
  const next = [...book]
  const approved = withoutAutoAdded(book[index])
  next[index] = approved
  return [next, approved]
}

export function approveContacts(
  book: readonly StoredContact[],
  l2Addresses: Iterable<string>,
): Changed<number> {
  const targets = new Set<string>()
  for (const addr of l2Addresses) targets.add(normalizeAddress(addr))
  if (targets.size === 0) return [[...book], 0]
  let count = 0
  const next = book.map((entry) => {
    if (
      entry.autoAdded &&
      addressKindOf(entry) === "aztec-l2" &&
      targets.has(normalizeAddress(entry.address))
    ) {
      count += 1
      return withoutAutoAdded(entry)
    }
    return entry
  })
  return [next, count]
}

export function modifyEntry(
  book: readonly StoredContact[],
  entry: Contact,
  original: ContactIdentity,
): Changed<void> {
  const originalEntry = book.find((e) => matchesIdentity(e, original))
  if (!originalEntry) throw new WalletError("unknown", "Original entry not found")
  if (!sameAddressIdentity(originalEntry, entry)) {
    validateDuplicateEntry(book, entry, originalEntry)
  } else {
    validateDuplicateName(book, entry.name, originalEntry)
  }
  const next = [...book]
  next[next.indexOf(originalEntry)] = replacing(originalEntry, entry)
  return [next, undefined]
}

export function removeEntry(
  book: readonly StoredContact[],
  target: ContactIdentity,
): Changed<void> {
  return [book.filter((entry) => !matchesIdentity(entry, target)), undefined]
}

type BookChange<T> = (book: readonly StoredContact[], now: number, id: () => string) => Changed<T>

export interface Contacts {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<StoredContact>>
  all(): Promise<readonly StoredContact[]>
  addEntry(entry: Contact): Promise<void>
  addEntries(entries: readonly Contact[]): Promise<void>
  importContacts(entries: readonly unknown[]): Promise<number>
  updateL2Address(tag: string, l2Address: string, w?: Write): Promise<string[]>
  upsertL1WalletContact(input: UpsertL1WalletContactInput): Promise<Contact>
  upsertL1WalletContacts(inputs: readonly UpsertL1WalletContactInput[], w?: Write): Promise<number>
  nameUnlabeledL1Contact(
    identity: { address: string; provider: string },
    name: string,
  ): Promise<boolean>
  updateL1WalletContact(input: UpdateL1WalletContactInput): Promise<Contact>
  mergeContact(entry: Contact): Promise<Contact>
  approveContact(l2Address: string): Promise<Contact | undefined>
  approveContacts(l2Addresses: readonly string[], w?: Write): Promise<number>
  modifyEntry(entry: Contact, original: ContactIdentity): Promise<void>
  removeEntry(target: ContactIdentity): Promise<void>
}

export function accountContacts(open: { contacts: Contacts | null }): Contacts {
  if (!open.contacts) throw new WalletError("wallet.notReady", "no account session")
  return open.contacts
}

const PREFIX = "acct/contacts"

export function createContacts({ db, now }: { db: Database; now: () => number }): Contacts {
  const store = persistentStore<StoredContact>(db, {
    prefix: PREFIX,
    version: 1,
    id: (contact) => contact.id,
    migrate: (from, w) => migrateContacts(from, w, PREFIX),
    load: "all",
  })
  const change = async <T>(rule: BookChange<T>, into?: Write): Promise<T> => {
    const run = async (w: Write) => {
      const saved = (await db.range(`${PREFIX}/`)).map(
        ([, raw]) => decodeRecord(raw) as StoredContact,
      )
      const at = now()
      const [book, result] = rule(saved, at, contactIds(saved, at))
      const before = new Map(saved.map((contact) => [contact.id, contact]))
      for (const contact of book) {
        if (before.get(contact.id) !== contact) await store.put(contact, w)
        before.delete(contact.id)
      }
      for (const id of before.keys()) await store.remove(id, w)
      return result
    }
    if (into) return run(into)
    await store.ready
    return db.write(run)
  }
  return {
    ready: store.ready,
    view: store.view,
    all: () => loadRecords(store.view),
    addEntry: (entry) => change((book, _, id) => addEntry(book, entry, id)),
    addEntries: (entries) => change((book, _, id) => addEntries(book, entries, id)),
    importContacts: (entries) => change((book, _, id) => importContacts(book, entries, id)),
    updateL2Address: (tag, address, w) => change((book) => updateL2Address(book, tag, address), w),
    upsertL1WalletContact: (input) =>
      change((book, at, id) => upsertL1WalletContact(book, input, at, id)),
    upsertL1WalletContacts: (inputs, w) =>
      change((book, at, id) => upsertL1WalletContacts(book, inputs, at, id), w),
    nameUnlabeledL1Contact: (identity, name) =>
      change((book) => nameUnlabeledL1Contact(book, identity, name)),
    updateL1WalletContact: (input) =>
      change((book, at, id) => updateL1WalletContact(book, input, at, id)),
    mergeContact: (entry) => change((book, _, id) => mergeContact(book, entry, id)),
    approveContact: (address) => change((book) => approveContact(book, address)),
    approveContacts: (addresses, w) => change((book) => approveContacts(book, addresses), w),
    modifyEntry: (entry, original) => change((book) => modifyEntry(book, entry, original)),
    removeEntry: (target) => change((book) => removeEntry(book, target)),
  }
}

export function storedContacts(db: {
  get(key: string): string | null | undefined
  keys(prefix: string): string[]
}): unknown[] {
  if (typeof db.get("acct/meta/contacts") === "string") {
    return db
      .keys(`${PREFIX}/`)
      .sort()
      .flatMap((key) => {
        const raw = db.get(key)
        return typeof raw === "string" ? [decodeRecord(raw)] : []
      })
  }
  const raw = db.get(CONTACT_STORAGE_KEY)
  if (raw === null || raw === undefined) return []
  const book = legacyBook(raw)
  if (!book) logger.warn("[historicContacts] a retired database holds a malformed contact book")
  return book ?? []
}

interface ContactRowFields {
  id: string
  name: string
  address: string
  provider?: string
  provenance?: "deposit-attested" | "saved-recipient"
  autoAdded?: boolean
}

export type ContactRow =
  | (ContactRowFields & { addressKind: "aztec-l2"; tag: string })
  | (ContactRowFields & { addressKind: "ethereum-l1"; tag?: undefined })

export function isPaymentContactEntry(entry: Contact): boolean {
  const addressKind = entry.addressKind ?? "aztec-l2"
  if (!entry.address) return false
  if (isZeroAddress(entry.address)) return false
  if (entry.l1Wallet?.deletedAt !== undefined) return false
  return addressKind === "ethereum-l1" || (addressKind === "aztec-l2" && !!entry.tag)
}

export function contactRowFromEntry(entry: Contact): ContactRow {
  const fields = {
    name: entry.name,
    address: entry.address,
    provider: entry.l1Wallet?.provider,
    provenance: entry.l1Wallet?.provenance,
    ...(entry.autoAdded && { autoAdded: true }),
  }
  if ((entry.addressKind ?? "aztec-l2") === "ethereum-l1") {
    const provider = entry.l1Wallet?.provider ?? "unknown"
    return {
      id: `l1:${provider}:${entry.address.toLowerCase()}`,
      ...fields,
      addressKind: "ethereum-l1",
    }
  }
  return { id: entry.tag!, ...fields, tag: entry.tag!, addressKind: "aztec-l2" }
}

export interface ContactDirectory {
  contacts: ContactRow[]
  hydrated: boolean
  failed: boolean
}

export function selectContactDirectory(book: RecordSet<Contact>): ContactDirectory {
  return {
    contacts: book.records.filter(isPaymentContactEntry).map(contactRowFromEntry),
    hydrated: book.loaded,
    failed: book.failed,
  }
}
