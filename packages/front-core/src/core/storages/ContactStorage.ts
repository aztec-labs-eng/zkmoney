import { CONTACT_STORAGE_KEY } from "./storage-constants.js"
import type { IStorageAdapter } from "./adapter.js"

/**
 * Address format a `Contact.address` is stored in:
 *   - `"aztec-l2"`            — a 32-byte Aztec L2 address (the real recipient).
 *   - `"ethereum-l1"`         — a 20-byte Ethereum L1 wallet address (deposit/recall).
 *   - `"pending-handshake"`   — a 20-byte XMTP/Ethereum-format handle from a QR
 *                               handshake before we know the peer's L2 address.
 *                               This is handshake state, not a payment route.
 */
export type AddressKind = "aztec-l2" | "ethereum-l1" | "pending-handshake"

export type L1WalletContactProvenance = "deposit-attested" | "saved-recipient"

/**
 * Root-level provenance for an L2 contact — distinct from the L1-only
 * `ContactL1Wallet.provenance`. Records *how* the L2 contact entered the book;
 * `"qr-scan"` marks a contact added via the QR/link handshake.
 */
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
  lastUsedAt?: number
}

export interface Contact {
  name: string
  address: string
  /** Missing means legacy Aztec L2 contact. */
  addressKind?: AddressKind
  // L2-only / pending-handshake metadata
  tag?: string
  email?: string
  verified?: boolean
  /** How this L2 contact was added (e.g. `"qr-scan"`). Absent for legacy/manual adds. */
  provenance?: ContactProvenance
  // L1-only (present iff addressKind === "ethereum-l1")
  avatar?: ContactAvatar
  l1Wallet?: ContactL1Wallet
}

/**
 * Identity descriptor for `removeEntry`, `modifyEntry`, and
 * `modifyEntryFromRegistry`. Replaced the bare-string-address parameter once
 * `Contact` started carrying L1 rows: the same Ethereum address string can
 * legally exist as both an L2 row and one or more L1 rows under different
 * providers.
 *
 * - Omit `addressKind` (or pass `"aztec-l2"`) to target an L2 row by address.
 * - For an L1 row, pass `addressKind: "ethereum-l1"` plus the `provider` slug
 *   that identifies the wallet (e.g. `"rainbow"`, `"metamask"`).
 *
 * Examples:
 *   removeEntry({ address })                                          // L2 default
 *   removeEntry({ address, addressKind: "ethereum-l1", provider })    // L1 row
 */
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
  avatar?: ContactAvatar
  lastUsedAt?: number
}

const normalizeName = (name: string): string => name.trim().replace(/\s+/g, "").toLowerCase()
const normalizeAddress = (address: string): string => address.toLowerCase()
const addressKindOf = (entry: Contact): AddressKind => entry.addressKind ?? "aztec-l2"

const sameL1WalletIdentity = (a: Contact, b: Contact): boolean => {
  if (addressKindOf(a) !== "ethereum-l1" || addressKindOf(b) !== "ethereum-l1") return false
  if (!a.l1Wallet?.provider || !b.l1Wallet?.provider) return false
  return (
    a.l1Wallet.provider === b.l1Wallet.provider &&
    normalizeAddress(a.address) === normalizeAddress(b.address)
  )
}

const sameAddressIdentity = (a: Contact, b: Contact): boolean => {
  const kindA = addressKindOf(a)
  const kindB = addressKindOf(b)
  if (kindA !== kindB) return false
  if (kindA === "ethereum-l1") return sameL1WalletIdentity(a, b)
  return normalizeAddress(a.address) === normalizeAddress(b.address)
}

/**
 * Loose collision check for the idempotent `addOrMergeContact` path: two
 * entries "are the same contact" if they match by address-identity OR share a
 * `tag` OR share a normalized display name. Unlike `sameAddressIdentity` (which
 * keys strictly on the address), this also folds tag/name collisions into a
 * no-op so the qr-scan add never trips the throwing duplicate validators.
 */
const collidesIdentity = (a: Contact, b: Contact): boolean => {
  if (sameAddressIdentity(a, b)) return true
  if (a.tag && b.tag && a.tag === b.tag) return true
  return normalizeName(a.name) === normalizeName(b.name)
}

const matchesIdentity = (entry: Contact, target: ContactIdentity): boolean => {
  const targetKind = target.addressKind ?? "aztec-l2"
  if (addressKindOf(entry) !== targetKind) return false
  if (targetKind === "ethereum-l1") {
    if (!target.provider || !entry.l1Wallet?.provider) return false
    if (entry.l1Wallet.provider !== target.provider) return false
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

export class ContactStorage {
  private static instance: ContactStorage | null = null
  private storage: IStorageAdapter
  private entries: Contact[] = []
  private loadPromise: Promise<void> | null = null

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): ContactStorage {
    if (!ContactStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      ContactStorage.instance = new ContactStorage(storage)
    }
    return ContactStorage.instance
  }

  /** Test seam — drops the singleton. Production code never calls this. */
  static resetForTests(): void {
    ContactStorage.instance = null
  }

  /**
   * Single-flight load. Subsequent callers share the in-flight promise.
   * Rejected loads clear the cached promise so a transient adapter failure
   * doesn't permanently lock the singleton — the next public call retries.
   */
  private ensureLoaded(): Promise<void> {
    if (this.loadPromise === null) {
      this.loadPromise = this.doLoad().catch((error) => {
        this.loadPromise = null
        throw error
      })
    }
    return this.loadPromise
  }

  /** Public initializer kept for caller compatibility (mobile calls this on mount). */
  public async initialize(): Promise<void> {
    await this.ensureLoaded()
  }

  private async doLoad(): Promise<void> {
    const raw = await this.storage.getItem(CONTACT_STORAGE_KEY)
    if (raw === null) {
      this.entries = []
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await this.storage.removeItem(CONTACT_STORAGE_KEY)
      this.entries = []
      return
    }

    if (!Array.isArray(parsed)) {
      // Old per-network or per-network+per-wallet shape. Wipe and treat as empty.
      await this.storage.removeItem(CONTACT_STORAGE_KEY)
      this.entries = []
      return
    }

    const cleaned: Contact[] = []
    let droppedAny = false
    for (const candidate of parsed) {
      if (this.isValidEntry(candidate)) {
        cleaned.push(candidate)
      } else {
        droppedAny = true
      }
    }

    this.entries = cleaned
    if (droppedAny) {
      // Persist the cleaned array so the same dirty data isn't re-filtered next launch.
      await this.saveToStorage()
    }
  }

  /**
   * Shape validation only. Address-format value validation runs at write time
   * via `validate.ts > addContactSchema`; storage validation only needs to keep
   * on-disk corruption from poisoning the in-memory list.
   *
   * Rules (aligned with `addContactSchema` shape semantics):
   *   - L1 row (`addressKind === "ethereum-l1"`): require `l1Wallet` shape with
   *     non-empty `provider` and known `provenance`.
   *   - L2 row with stray `l1Wallet`: still validate `l1Wallet` shape (drop on
   *     malformed) — `addContactSchema` validates the field whenever present.
   *   - Legacy L2 row without `l1Wallet`: no L1 validation.
   */
  private isValidEntry(value: unknown): value is Contact {
    if (value === null || typeof value !== "object") return false
    const v = value as Record<string, unknown>
    if (typeof v.name !== "string" || typeof v.address !== "string") return false
    // Match `validate.ts > addContactSchema` — `name: z.string().min(1)`. An
    // empty name on disk surfaces as a blank contact row in the UI; drop it.
    if (v.name.length === 0) return false
    if (v.tag !== undefined && typeof v.tag !== "string") return false
    if (v.email !== undefined && typeof v.email !== "string") return false
    if (v.verified !== undefined && typeof v.verified !== "boolean") return false
    if (v.provenance !== undefined && v.provenance !== "qr-scan") return false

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

    if (v.avatar !== undefined && !this.isValidAvatar(v.avatar)) return false

    const l1Wallet = v.l1Wallet
    if (l1Wallet !== undefined) {
      if (!this.isValidL1Wallet(l1Wallet)) return false
    } else if (addressKind === "ethereum-l1") {
      // L1 rows require l1Wallet metadata; otherwise dedup can't disambiguate.
      return false
    }

    return true
  }

  private isValidAvatar(value: unknown): boolean {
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

  private isValidL1Wallet(value: unknown): boolean {
    if (value === null || typeof value !== "object") return false
    const v = value as Record<string, unknown>
    if (typeof v.provider !== "string" || v.provider.length === 0) return false
    if (v.provenance !== "deposit-attested" && v.provenance !== "saved-recipient") return false
    if (v.walletId !== undefined && typeof v.walletId !== "string") return false
    if (v.walletName !== undefined && typeof v.walletName !== "string") return false
    if (v.imageUrl !== undefined && typeof v.imageUrl !== "string") return false
    if (v.lastUsedAt !== undefined && typeof v.lastUsedAt !== "number") return false
    return true
  }

  private async saveToStorage(): Promise<void> {
    await this.storage.setItem(CONTACT_STORAGE_KEY, JSON.stringify(this.entries))
  }

  public async getEntries(): Promise<Contact[]> {
    await this.ensureLoaded()
    return this.entries
  }

  public async findByTag(tag: string): Promise<Contact | undefined> {
    await this.ensureLoaded()
    return this.entries.find((entry) => entry.tag === tag)
  }

  public async addEntry(entry: Contact): Promise<void> {
    await this.ensureLoaded()
    this.validateDuplicateEntry(entry)
    this.entries.push(entry)
    await this.saveToStorage()
  }

  public async addEntries(entries: Contact[]): Promise<void> {
    await this.ensureLoaded()
    for (const entry of entries) {
      this.validateDuplicateEntry(entry)
    }
    this.entries.push(...entries)
    await this.saveToStorage()
  }

  /**
   * Auto-attestation upsert. Identity-merges by `(provider, addressLower)`
   * (`sameL1WalletIdentity`). Per R4a, this path **does not** run cross-kind
   * name uniqueness — blocking a deposit-attest because the user happens to
   * have an L2 contact with the same name would silently break the
   * deposit→withdraw recall product principle. User-initiated paths
   * (`addEntry`, `modifyEntry`) still validate names.
   */
  public async upsertL1WalletContact(input: UpsertL1WalletContactInput): Promise<Contact> {
    await this.ensureLoaded()
    const now = Date.now()
    const incomingWallet: ContactL1Wallet = {
      provider: input.provider,
      walletId: input.walletId,
      walletName: input.walletName,
      imageUrl: input.imageUrl,
      provenance: input.provenance,
      lastUsedAt: input.lastUsedAt ?? now,
    }
    const incoming: Contact = {
      name: input.name,
      address: input.address,
      addressKind: "ethereum-l1",
      avatar:
        input.avatar ??
        (input.imageUrl
          ? {
              type: "image",
              url: input.imageUrl,
            }
          : undefined),
      l1Wallet: incomingWallet,
    }

    const existingIndex = this.entries.findIndex((entry) => sameL1WalletIdentity(entry, incoming))
    if (existingIndex === -1) {
      this.entries.push(incoming)
      await this.saveToStorage()
      return incoming
    }

    const existing = this.entries[existingIndex]
    const existingWallet = existing.l1Wallet
    // Field merge wins on null/undefined — never on falsy values like
    // empty string. `??` is correct here; `||` would let an empty existing
    // name be silently overwritten by an attestation rename.
    const next: Contact = {
      ...existing,
      name: existing.name ?? incoming.name,
      address: incoming.address,
      addressKind: "ethereum-l1",
      avatar: incoming.avatar ?? existing.avatar,
      l1Wallet: {
        provider: incomingWallet.provider ?? existingWallet?.provider ?? "unknown",
        walletId: incomingWallet.walletId ?? existingWallet?.walletId,
        walletName: incomingWallet.walletName ?? existingWallet?.walletName,
        imageUrl: incomingWallet.imageUrl ?? existingWallet?.imageUrl,
        provenance: strongerProvenance(existingWallet?.provenance, incomingWallet.provenance),
        lastUsedAt: Math.max(existingWallet?.lastUsedAt ?? 0, incomingWallet.lastUsedAt ?? now),
      },
    }

    this.entries[existingIndex] = next
    await this.saveToStorage()
    return next
  }

  /**
   * No-op-on-duplicate contact add. The centralized add path for callers (e.g. the
   * QR handshake scanner/receiver) that must not throw when the contact already
   * exists. Unlike `addEntry` — which throws on any address/tag/name collision —
   * this is **idempotent and non-throwing on ANY duplicate identity**:
   *   - returns the existing entry unchanged when an existing row collides by
   *     address OR tag OR normalized name (idempotent re-add / merge), and
   *   - otherwise pushes the genuinely-new entry and persists.
   *
   * Rationale (qr-scan): a QR/link handshake hands us an externally-scanned
   * identity that is authoritative for THIS add — the scanner deliberately
   * scanned this code. A new L2 address whose tag or display name happens to
   * collide with an existing book entry must NOT throw: a throw here would (a)
   * surface to the scanner as a bogus "Invalid QR code" with no add, and (b)
   * on the receiver side bubble to the outer catch → `deferred` → the driver
   * re-presents the same connect-back every poll forever (burns the budget,
   * blob never deleted). Treating any identity collision as a no-op keeps the
   * operation idempotent and the handshake loop terminating.
   *
   * Returns the resulting (existing, upgraded, or newly-added) contact. Pending
   * handshake rows are allowed to upgrade to real L2 rows when a later scan or
   * connect-back brings the missing address. The throwing `addEntry` path is
   * unchanged for its other (user-initiated) callers.
   */
  public async addOrMergeContact(entry: Contact): Promise<Contact> {
    await this.ensureLoaded()

    const existingIndex = this.entries.findIndex((e) => collidesIdentity(e, entry))
    const existing = existingIndex === -1 ? undefined : this.entries[existingIndex]
    if (existing) {
      if (addressKindOf(existing) === "pending-handshake" && addressKindOf(entry) === "aztec-l2") {
        this.entries[existingIndex] = entry
        await this.saveToStorage()
        return entry
      }
      return existing
    }

    this.entries.push(entry)
    await this.saveToStorage()
    return entry
  }

  public async modifyEntry(entry: Contact, original: ContactIdentity): Promise<void> {
    await this.ensureLoaded()

    const originalEntry = this.entries.find((e) => matchesIdentity(e, original))
    if (!originalEntry) {
      throw new Error("Original entry not found")
    }

    if (!sameAddressIdentity(originalEntry, entry)) {
      this.validateDuplicateEntryExcluding(entry, originalEntry)
    } else {
      this.validateDuplicateNameExcluding(entry.name, originalEntry)
    }

    const index = this.entries.indexOf(originalEntry)
    if (index !== -1) {
      this.entries[index] = entry
      await this.saveToStorage()
    }
  }

  public async modifyEntryFromRegistry(entry: Contact, original: ContactIdentity): Promise<void> {
    await this.ensureLoaded()

    const entryIndex = this.entries.findIndex((e) => matchesIdentity(e, original))
    if (entryIndex === -1) {
      const targetIndex = this.entries.findIndex((e) => sameAddressIdentity(e, entry))
      if (targetIndex !== -1) {
        this.entries[targetIndex] = entry
        await this.saveToStorage()
        return
      }

      this.entries.push(entry)
      await this.saveToStorage()
      return
    }

    const originalEntry = this.entries[entryIndex]
    if (!sameAddressIdentity(originalEntry, entry)) {
      const conflictingEntry = this.entries.find(
        (e) => sameAddressIdentity(e, entry) && e !== originalEntry,
      )

      if (conflictingEntry) {
        this.entries = this.entries.filter((e) => e !== conflictingEntry)
        const newEntryIndex = this.entries.indexOf(originalEntry)
        if (newEntryIndex !== -1) {
          this.entries[newEntryIndex] = entry
          await this.saveToStorage()
        } else {
          console.error(`Original entry lost after removing conflict`)
        }
      } else {
        this.entries[entryIndex] = entry
        await this.saveToStorage()
      }
    } else {
      this.entries[entryIndex] = entry
      await this.saveToStorage()
    }
  }

  private validateDuplicateEntry(entry: Contact): void {
    if (this.entries.some((e) => sameAddressIdentity(e, entry))) {
      throw new Error("Duplicate entry - address")
    }
    if (entry.tag && this.entries.some((e) => e.tag === entry.tag)) {
      throw new Error("Duplicate entry - tag")
    }
    if (entry.email && this.entries.some((e) => e.email === entry.email)) {
      throw new Error("Duplicate entry - email")
    }
    this.validateDuplicateName(entry.name)
  }

  private validateDuplicateName(name: string): void {
    const normalized = normalizeName(name)
    if (this.entries.some((e) => normalizeName(e.name) === normalized)) {
      throw new Error("Duplicate entry - name")
    }
  }

  private validateDuplicateEntryExcluding(entry: Contact, excludeEntry: Contact): void {
    if (this.entries.some((e) => sameAddressIdentity(e, entry) && e !== excludeEntry)) {
      throw new Error("Duplicate entry - address")
    }
    if (entry.tag && this.entries.some((e) => e.tag === entry.tag && e !== excludeEntry)) {
      throw new Error("Duplicate entry - tag")
    }
    if (entry.email && this.entries.some((e) => e.email === entry.email && e !== excludeEntry)) {
      throw new Error("Duplicate entry - email")
    }
    this.validateDuplicateNameExcluding(entry.name, excludeEntry)
  }

  private validateDuplicateNameExcluding(name: string, excludeEntry: Contact): void {
    const normalized = normalizeName(name)
    if (
      this.entries.some((e) => normalizeName(e.name) === normalized && e !== excludeEntry)
    ) {
      throw new Error("Duplicate entry - name")
    }
  }

  public async removeEntry(target: ContactIdentity): Promise<void> {
    await this.ensureLoaded()
    this.entries = this.entries.filter((entry) => !matchesIdentity(entry, target))
    await this.saveToStorage()
  }

  public async removeAllEntries(): Promise<void> {
    await this.ensureLoaded()
    this.entries = []
    await this.saveToStorage()
  }

  public async clear(): Promise<void> {
    // Drain any in-flight load before tearing down state, otherwise a pending
    // doLoad could resume after the clear and re-persist stale data.
    await this.ensureLoaded()
    await this.storage.removeItem(CONTACT_STORAGE_KEY)
    this.entries = []
    this.loadPromise = null
  }
}
