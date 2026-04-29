/**
 * LinkedWalletStorage — per-network on-device store of linked L1 wallets.
 *
 * Mirrors AddressBookStorage's singleton + IStorageAdapter + per-network
 * partition pattern. Holds one record per (provider, addressLower) pair.
 * Written when the user successfully links a wallet via WalletConnect (or
 * when the EIP-681 deposit path attests an address with a known provider).
 *
 * Identity scoping: same address linked from two providers (e.g. the same
 * 0xABC seed in both Rainbow and MetaMask) produces two distinct rows. The
 * `(provider, addressLower)` tuple is the canonical counterparty key.
 *
 * upsert() is idempotent on (provider, addressLower) with explicit
 * field-level merge rules — provider/address immutable on existing rows,
 * linkedAt always updates, accountLabel/walletImageUrl preserved on null/
 * undefined so a re-link without an explicit label doesn't clobber a
 * user-edited one.
 */

import { LINKED_WALLETS_STORAGE_KEY } from "./constants"
import { NetworkStorage } from "./NetworkStorage"
import { IStorageAdapter } from "./adapter"

export interface LinkedWalletRecord {
  /** Stable identity: `wallet:<provider>:<addressLower>`. */
  id: string
  /** Provider slug from the WALLETS table (e.g. "rainbow", "metamask"). "unknown" for un-derivable. */
  provider: string
  /** L1 address (preserve checksum casing as provided by caller). */
  address: string
  /** Optional user-given label, e.g. "Salary Account". Persisted across re-links unless caller passes a non-null value to overwrite. */
  accountLabel?: string
  /** ms epoch — most recent successful link / re-link. */
  linkedAt: number
  /** Cached provider logo URL from WalletConnect ListedWallet metadata. */
  walletImageUrl?: string
}

export type LinkedWalletListener = (records: LinkedWalletRecord[]) => void

function buildId(provider: string, address: string): string {
  return `wallet:${provider}:${address.toLowerCase()}`
}

export class LinkedWalletStorage {
  private static instance: LinkedWalletStorage | null = null
  private storage: IStorageAdapter
  private networkEntriesMap: Record<string, LinkedWalletRecord[]> = {}
  private loaded = false
  private listeners: Set<LinkedWalletListener> = new Set()

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): LinkedWalletStorage {
    if (!LinkedWalletStorage.instance) {
      if (!storage) {
        throw new Error("First call to LinkedWalletStorage.get() requires a storage adapter")
      }
      LinkedWalletStorage.instance = new LinkedWalletStorage(storage)
    }
    return LinkedWalletStorage.instance
  }

  /** Test seam — drops the singleton. Production code never calls this. */
  static resetForTests(): void {
    LinkedWalletStorage.instance = null
  }

  public async initialize(): Promise<void> {
    if (this.loaded) return
    const stored = await this.storage.getItem(LINKED_WALLETS_STORAGE_KEY)
    if (stored) {
      try {
        this.networkEntriesMap = JSON.parse(stored)
      } catch {
        this.networkEntriesMap = {}
      }
    } else {
      this.networkEntriesMap = {}
    }
    this.loaded = true
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) await this.initialize()
  }

  private async getCurrentNetworkEntries(): Promise<LinkedWalletRecord[]> {
    await this.ensureLoaded()
    const network = (await NetworkStorage.get().getNetwork()).name
    if (!this.networkEntriesMap[network]) {
      this.networkEntriesMap[network] = []
    }
    return this.networkEntriesMap[network]
  }

  private async saveToStorage(): Promise<void> {
    await this.storage.setItem(LINKED_WALLETS_STORAGE_KEY, JSON.stringify(this.networkEntriesMap))
  }

  private async notifyListeners(): Promise<void> {
    if (this.listeners.size === 0) return
    const snapshot = await this.list()
    for (const fn of this.listeners) {
      try {
        fn(snapshot)
      } catch (err) {
        console.warn("LinkedWalletStorage listener threw", err)
      }
    }
  }

  /**
   * Subscribe to list changes. Fires after every upsert/remove/clear with the
   * current network's snapshot. Returns an unsubscribe function.
   */
  public subscribe(listener: LinkedWalletListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Returns the current network's linked-wallet list, sorted by linkedAt desc. */
  public async list(): Promise<LinkedWalletRecord[]> {
    const entries = await this.getCurrentNetworkEntries()
    return [...entries].sort((a, b) => b.linkedAt - a.linkedAt)
  }

  public async lookup(
    provider: string,
    address: string,
  ): Promise<LinkedWalletRecord | undefined> {
    const entries = await this.getCurrentNetworkEntries()
    const key = address.toLowerCase()
    return entries.find((r) => r.provider === provider && r.address.toLowerCase() === key)
  }

  /**
   * Insert or update a record by `(provider, addressLower)`. Field merge rules:
   *  - `provider` and `address` are immutable on existing rows
   *  - `linkedAt` is always updated to the call timestamp (or `now` if the
   *    caller doesn't pass one)
   *  - `accountLabel` and `walletImageUrl` are updated only when the caller
   *    passes a non-null/non-undefined value — null/undefined preserve the
   *    existing field so a re-link without an explicit label doesn't clobber
   *    a user-edited one.
   */
  public async upsert(input: {
    provider: string
    address: string
    accountLabel?: string | null
    walletImageUrl?: string | null
    linkedAt?: number
  }): Promise<LinkedWalletRecord> {
    if (!input.provider) {
      throw new Error("LinkedWalletStorage.upsert: provider is required")
    }
    if (!input.address) {
      throw new Error("LinkedWalletStorage.upsert: address is required")
    }

    const entries = await this.getCurrentNetworkEntries()
    const key = input.address.toLowerCase()
    const now = input.linkedAt ?? Date.now()

    const existingIndex = entries.findIndex(
      (r) => r.provider === input.provider && r.address.toLowerCase() === key,
    )

    let next: LinkedWalletRecord
    if (existingIndex >= 0) {
      const existing = entries[existingIndex]
      next = {
        ...existing,
        // provider + address are immutable on existing rows
        linkedAt: now,
        accountLabel:
          input.accountLabel === null || input.accountLabel === undefined
            ? existing.accountLabel
            : input.accountLabel,
        walletImageUrl:
          input.walletImageUrl === null || input.walletImageUrl === undefined
            ? existing.walletImageUrl
            : input.walletImageUrl,
      }
      entries[existingIndex] = next
    } else {
      next = {
        id: buildId(input.provider, input.address),
        provider: input.provider,
        address: input.address,
        accountLabel: input.accountLabel ?? undefined,
        walletImageUrl: input.walletImageUrl ?? undefined,
        linkedAt: now,
      }
      entries.push(next)
    }

    await this.saveToStorage()
    await this.notifyListeners()
    return next
  }

  public async remove(provider: string, address: string): Promise<void> {
    const entries = await this.getCurrentNetworkEntries()
    const key = address.toLowerCase()
    const network = (await NetworkStorage.get().getNetwork()).name
    this.networkEntriesMap[network] = entries.filter(
      (r) => !(r.provider === provider && r.address.toLowerCase() === key),
    )
    await this.saveToStorage()
    await this.notifyListeners()
  }

  /** Wipe all entries on every network. */
  public async clear(): Promise<void> {
    this.networkEntriesMap = {}
    await this.storage.removeItem(LINKED_WALLETS_STORAGE_KEY)
    await this.notifyListeners()
  }
}
