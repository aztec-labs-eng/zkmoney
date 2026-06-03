/**
 * WalletStateSource — the pure reader/merger seam over the front-core stores
 * (Unit 6 / R2, R3, R7a, R8, R10a).
 *
 * `collect()` snapshots the irrecoverable on-device layer (contacts, settled
 * transactions, terminal bridge records, and the account display identity) into
 * a `WalletStateBundle`. `merge()` re-applies a bundle on restore via the
 * insert-if-absent store methods, guarded by the R7a account-binding check.
 *
 * Decoupled from the concrete store classes: the production impl
 * (`WalletStateSourceImpl`) constructor-injects narrow structural store ports
 * (`ContactStore`, `TransactionStore`, …) so the real front-core singletons
 * satisfy it in production while a unit test can drive it over the real store
 * classes backed by an in-memory adapter (or lightweight fakes). The seam holds
 * only the data types from `@obsidion/front-core` — no upward import.
 *
 * `previewMerge()` is a first-class read-only port: it runs the same per-slice
 * net-new computation as `merge()` (one shared `computeNetNew`) so the restore
 * preview's counts provably equal what `merge()` inserts.
 */

import type {
  AccountState,
  Contact,
  DepositRecord,
  Transaction,
  TransactionStatus,
  WithdrawalRecord,
} from "@obsidion/front-core"

/** Settled tri-state statuses — the only transactions a backup surfaces (R3). */
const SETTLED_STATUSES: ReadonlySet<TransactionStatus> = new Set<TransactionStatus>([
  "success",
  "failed",
])

/** Account display identity — projected to `{ completeAddress, name }` ONLY (R10a). */
export interface WalletStateAccount {
  completeAddress: string
  name: string
}

/**
 * The encrypted wallet-state backup payload. A single top-level `v` versions
 * the whole bundle — there are NO per-slice schema versions (pre-release: fresh
 * installs, no back-compat). `account` is `null` only when no account exists at
 * collect time; a restore of a null-account bundle is rejected as corrupt (R7a).
 */
export interface WalletStateBundle {
  v: 1
  /** Backup creation time (ns) — `now() * 1e6`. */
  exportedAtNs: number
  account: WalletStateAccount | null
  contacts: Contact[]
  transactions: Transaction[]
  deposits: DepositRecord[]
  withdrawals: WithdrawalRecord[]
}

/** Per-slice count of rows a merge inserted (or a preview would insert). */
export interface MergeReport {
  contacts: number
  transactions: number
  deposits: number
  withdrawals: number
}

/**
 * The reader/merger port the orchestrator depends on. Pure of native and iCloud
 * concerns — only reads/writes the on-device stores and the active network.
 */
export interface WalletStateSource {
  /** Snapshot the in-scope slices into a bundle (R2 best-effort sequential read). */
  collect(): Promise<WalletStateBundle>
  /** Apply a bundle (insert-if-absent), guarded by the R7a binding check. */
  merge(bundle: WalletStateBundle): Promise<MergeReport>
  /** Net-new counts a `merge` would insert, computed read-only (no writes). */
  previewMerge(bundle: WalletStateBundle): Promise<MergeReport>
  /** The current account's complete address, or `null` if none exists. */
  accountAddress(): Promise<string | null>
  /**
   * Stable L2 network identifier scoping the backup object name. Sourced from
   * `NetworkStorage.getNetwork()` (the stable `type`/`name`, NOT the mutable
   * first-block-hash `id`), so it is async — never the sync shape.
   */
  env(): Promise<string>
}

// ── Narrow structural store ports ──────────────────────────────────────────
// Exactly the methods the impl calls; the real front-core singletons (and
// in-memory-backed instances in tests) satisfy these structurally.

export interface ContactStore {
  getEntries(): Promise<Contact[]>
  importEntries(contacts: Contact[]): Promise<number>
}

export interface TransactionStore {
  getTransactions(): Promise<Transaction[]>
  importRows(rows: Transaction[]): Promise<number>
}

export interface DepositStore {
  load(): Promise<void>
  listTerminal(): DepositRecord[]
  insertIfAbsent(record: DepositRecord): Promise<boolean>
  get(depositAddress: DepositRecord["depositAddress"]): DepositRecord | null
}

export interface WithdrawalStore {
  load(): Promise<void>
  listTerminal(): WithdrawalRecord[]
  insertIfAbsent(record: WithdrawalRecord): Promise<boolean>
  get(keyOrHash: string): WithdrawalRecord | null
}

export interface AccountStore {
  getAccount(): Promise<AccountState | undefined>
  updateAccount(accountState: AccountState): Promise<void>
}

export interface NetworkSource {
  getNetwork(): Promise<{ type: string; name: string }>
}

export interface WalletStateSourceStores {
  contacts: ContactStore
  transactions: TransactionStore
  deposits: DepositStore
  withdrawals: WithdrawalStore
  account: AccountStore
  network: NetworkSource
}

/**
 * Raised when a restore bundle fails the R7a account-binding check (a `null`
 * account or a `completeAddress` that does not match this device's account).
 * The orchestrator maps it to a `corrupt` outcome and never merges.
 */
export class WalletStateBindingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "WalletStateBindingError"
  }
}

// ── Contact identity (mirrors ContactStorage's module-private predicate) ────
// Re-derived over the public `Contact` shape so `computeNetNew`'s contact count
// matches `ContactStorage.importEntries`'s reported insert count exactly. Only
// pure inserts (no identity match) count — an L1-identity match merges in-place
// and is NOT counted as an insert, identical to `importEntries`.

const addressKindOf = (entry: Contact): "aztec-l2" | "ethereum-l1" =>
  entry.addressKind ?? "aztec-l2"
const normalizeAddress = (address: string): string => address.toLowerCase()

const sameAddressIdentity = (a: Contact, b: Contact): boolean => {
  const kindA = addressKindOf(a)
  const kindB = addressKindOf(b)
  if (kindA !== kindB) return false
  if (kindA === "ethereum-l1") {
    if (!a.l1Wallet?.provider || !b.l1Wallet?.provider) return false
    return (
      a.l1Wallet.provider === b.l1Wallet.provider &&
      normalizeAddress(a.address) === normalizeAddress(b.address)
    )
  }
  return normalizeAddress(a.address) === normalizeAddress(b.address)
}

/**
 * The names a freshly-recovered account carries before the user renames it. A
 * backed-up name is adopted only when the on-device name is one of these (O4) —
 * an explicit on-device rename always wins over the backup.
 */
const DEFAULT_ACCOUNT_NAMES: ReadonlySet<string> = new Set(["", "My Account", "Account"])

const isDefaultAccountName = (name: string): boolean => DEFAULT_ACCOUNT_NAMES.has(name.trim())

/**
 * The net-new rows (per slice) a merge would insert against the CURRENT store
 * state. Shared by `merge` and `previewMerge` so the preview's counts provably
 * equal what `merge` inserts. The deposit/withdrawal/transaction lists are the
 * exact rows handed to the importers; `contactInserts` is a COUNT only, because
 * `merge` passes the full contact slice to `importEntries` (so L1 provenance
 * merges still happen) and `importEntries`'s reported insert count equals the
 * number of no-identity-match incoming contacts computed here.
 */
interface NetNew {
  contactInserts: number
  transactions: Transaction[]
  deposits: DepositRecord[]
  withdrawals: WithdrawalRecord[]
}

export class WalletStateSourceImpl implements WalletStateSource {
  private readonly now: () => number

  constructor(
    private readonly stores: WalletStateSourceStores,
    now: () => number = Date.now,
  ) {
    this.now = now
  }

  async collect(): Promise<WalletStateBundle> {
    const { contacts, transactions, deposits, withdrawals, account } = this.stores

    // Bridge stores read from an in-memory Map; load first or a fresh process
    // would surface an empty list. `getEntries`/`getTransactions` self-load.
    await deposits.load()
    await withdrawals.load()

    // `getEntries()` returns the live internal array — copy each slice so a
    // later store mutation can't retroactively alter the captured bundle.
    const contactRows = [...(await contacts.getEntries())]
    const settledTx = (await transactions.getTransactions()).filter((tx) =>
      SETTLED_STATUSES.has(tx.status),
    )
    const depositRows = [...deposits.listTerminal()]
    const withdrawalRows = [...withdrawals.listTerminal()]

    const stored = await account.getAccount()
    const accountSlice: WalletStateAccount | null = stored
      ? { completeAddress: stored.completeAddress, name: stored.name }
      : null

    return {
      v: 1,
      exportedAtNs: this.now() * 1_000_000,
      account: accountSlice,
      contacts: contactRows,
      transactions: settledTx,
      deposits: depositRows,
      withdrawals: withdrawalRows,
    }
  }

  async merge(bundle: WalletStateBundle): Promise<MergeReport> {
    const stored = await this.stores.account.getAccount()
    const onDeviceAddress = stored?.completeAddress ?? null
    // R7a: a backup is only trustworthy if it is bound to THIS device's
    // account. A null account or a mismatched address means the bundle is for a
    // different wallet (or corrupt) — refuse rather than poison local state.
    if (!bundle.account || bundle.account.completeAddress !== onDeviceAddress) {
      throw new WalletStateBindingError(
        "wallet-state bundle account does not match the on-device account",
      )
    }

    // Pass the FULL contact slice to `importEntries` so L1 provenance merges
    // still happen; its returned insert count equals `computeNetNew`'s
    // `contactInserts`. The other slices insert exactly the net-new rows.
    const netNew = await this.computeNetNew(bundle)
    const contacts = await this.stores.contacts.importEntries(bundle.contacts)
    const transactions = await this.stores.transactions.importRows(netNew.transactions)

    let deposits = 0
    for (const record of netNew.deposits) {
      if (await this.stores.deposits.insertIfAbsent(record)) deposits += 1
    }
    let withdrawals = 0
    for (const record of netNew.withdrawals) {
      if (await this.stores.withdrawals.insertIfAbsent(record)) withdrawals += 1
    }

    // O4: adopt the backed-up account name only when the on-device name is
    // still empty/default — an explicit on-device rename always wins.
    if (stored && bundle.account.name && isDefaultAccountName(stored.name)) {
      await this.stores.account.updateAccount({ ...stored, name: bundle.account.name })
    }

    return { contacts, transactions, deposits, withdrawals }
  }

  async previewMerge(bundle: WalletStateBundle): Promise<MergeReport> {
    // Read-only dry run. R7a still applies — a foreign/null-account bundle has
    // no meaningful net-new preview and must surface as corrupt to the caller.
    const onDeviceAddress = (await this.stores.account.getAccount())?.completeAddress ?? null
    if (!bundle.account || bundle.account.completeAddress !== onDeviceAddress) {
      throw new WalletStateBindingError(
        "wallet-state bundle account does not match the on-device account",
      )
    }
    const netNew = await this.computeNetNew(bundle)
    return {
      contacts: netNew.contactInserts,
      transactions: netNew.transactions.length,
      deposits: netNew.deposits.length,
      withdrawals: netNew.withdrawals.length,
    }
  }

  async accountAddress(): Promise<string | null> {
    return (await this.stores.account.getAccount())?.completeAddress ?? null
  }

  async env(): Promise<string> {
    // Stable network identity — `type` (the `Network` enum value) is the
    // forward-looking scope. Never the first-block-hash `id`, which resets to
    // "" on a node-URL change and would orphan a prior backup.
    return (await this.stores.network.getNetwork()).type
  }

  /**
   * Compute, against the CURRENT store state, the rows a merge would insert.
   * Pure read: loads the bridge stores and reads each slice, then diffs the
   * bundle against it using the same identity rule each importer uses
   * (`sameAddressIdentity` for contacts, the lowercased natural key for bridge
   * records, the composite/synthetic identity for transactions via the store's
   * own dedup — here we rely on `importRows` being insert-if-absent over a list
   * that is itself deduped by the same key, so passing the net-new list and
   * passing the full list yield the same inserted set/count).
   */
  private async computeNetNew(bundle: WalletStateBundle): Promise<NetNew> {
    const { contacts, transactions, deposits, withdrawals } = this.stores
    await deposits.load()
    await withdrawals.load()

    const existingContacts = await contacts.getEntries()
    const contactInserts = bundle.contacts.filter(
      (incoming) => !existingContacts.some((entry) => sameAddressIdentity(entry, incoming)),
    ).length

    // Transactions: dedup the bundle slice by the same composite identity the
    // store uses, against the current persisted rows. `importRows` is
    // insert-if-absent across the existing list AND earlier rows in the batch,
    // so this mirrors it: a row counts as net-new iff its identity is not
    // already present and not seen earlier in this slice.
    const existingTx = await transactions.getTransactions()
    const seenTx = new Set(existingTx.map(transactionIdentity))
    const netNewTx: Transaction[] = []
    for (const tx of bundle.transactions) {
      const id = transactionIdentity(tx)
      if (seenTx.has(id)) continue
      seenTx.add(id)
      netNewTx.push(tx)
    }

    const presentDeposit = (record: DepositRecord): boolean =>
      deposits.get(record.depositAddress) !== null
    const netNewDeposits = bundle.deposits.filter((record) => !presentDeposit(record))

    const presentWithdrawal = (record: WithdrawalRecord): boolean =>
      withdrawals.get(record.localId) !== null
    const netNewWithdrawals = bundle.withdrawals.filter((record) => !presentWithdrawal(record))

    return {
      contactInserts,
      transactions: netNewTx,
      deposits: netNewDeposits,
      withdrawals: netNewWithdrawals,
    }
  }
}

/**
 * Dedup identity for a transaction row, mirroring
 * `TransactionStorage.importIdentity`: the composite `(action, txHash)` when a
 * hash is present, else the `operationId`, else a synthetic content hash over
 * the fields that distinguish hashless terminal rows. Kept in lockstep with the
 * store so the restore preview's transaction count matches what `importRows`
 * inserts. `kind` defaults to `"send"` for legacy rows, matching the store.
 */
function transactionIdentity(tx: Transaction): string {
  if (typeof tx.txHash === "string" && tx.txHash !== "") {
    return `hash:${tx.action}:${tx.txHash}`
  }
  if (tx.operationId) {
    return `op:${tx.action}:${tx.operationId}`
  }
  const kind = tx.kind ?? "send"
  const to = (tx as { to?: string }).to ?? ""
  const amount = (tx as { token?: { amount?: string } }).token?.amount ?? ""
  const endTime = tx.endTime ?? ""
  return `synth:${tx.action}:${kind}:${to}:${amount}:${endTime}`
}
