import { beforeEach, describe, expect, it } from "vitest"
import {
  ContactStorage,
  DepositStorage,
  WithdrawalStorage,
  type AccountState,
  type Contact,
  type DepositRecord,
  type Transaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"

import {
  WalletStateBindingError,
  WalletStateSourceImpl,
  type AccountStore,
  type NetworkSource,
  type TransactionStore,
  type WalletStateBundle,
} from "../../../src/backend/wallet-state/WalletStateSource"
import { openBundle, sealBundle } from "../../../src/backend/xmtp/archiveIdentity"
import { InMemoryStorage } from "../../helpers/InMemoryStorage"

const ADDRESS = "0xacc0untaddress"

// ── Real-store reset helpers (process-wide singletons) ──────────────────────
function resetStores(): void {
  ;(ContactStorage as unknown as { instance: ContactStorage | null }).instance = null
  ;(DepositStorage as unknown as { instance: DepositStorage | null }).instance = null
  ;(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null }).instance = null
}

// ── In-memory fakes for the narrow non-shimmed ports ────────────────────────
// `TransactionStore`'s real class pulls @aztec at module load (absent in the
// wallet-mobile vitest env), so we drive a fake whose `importRows` mirrors the
// store's insert-if-absent-by-composite-identity contract. The dedup logic
// actually under test (collect filtering + computeNetNew) lives in the source.
function txIdentity(tx: Transaction): string {
  if (typeof tx.txHash === "string" && tx.txHash !== "") return `hash:${tx.action}:${tx.txHash}`
  if (tx.operationId) return `op:${tx.action}:${tx.operationId}`
  const kind = tx.kind ?? "send"
  const to = (tx as { to?: string }).to ?? ""
  const amount = (tx as { token?: { amount?: number } }).token?.amount ?? ""
  const endTime = tx.endTime ?? ""
  return `synth:${tx.action}:${kind}:${to}:${amount}:${endTime}`
}

class FakeTransactionStore implements TransactionStore {
  rows: Transaction[]
  constructor(initial: Transaction[] = []) {
    this.rows = [...initial]
  }
  async getTransactions(): Promise<Transaction[]> {
    return this.rows
  }
  async importRows(rows: Transaction[]): Promise<number> {
    const seen = new Set(this.rows.map(txIdentity))
    let inserted = 0
    for (const row of rows) {
      const id = txIdentity(row)
      if (seen.has(id)) continue
      seen.add(id)
      this.rows.push(row)
      inserted += 1
    }
    return inserted
  }
}

class FakeAccountStore implements AccountStore {
  constructor(private account: AccountState | undefined) {}
  async getAccount(): Promise<AccountState | undefined> {
    return this.account
  }
  async updateAccount(accountState: AccountState): Promise<void> {
    this.account = accountState
  }
  peek(): AccountState | undefined {
    return this.account
  }
}

const network: NetworkSource = {
  getNetwork: async () => ({ type: "testnet", name: "testnet" }),
}

function account(name = "Alice"): AccountState {
  return {
    name,
    completeAddress: ADDRESS,
    signKeyConfig: { type: 0, webauthnData: { credentialId: "c", pubkey: "p" } },
  } as AccountState
}

// ── Fixtures ────────────────────────────────────────────────────────────────
function contact(name: string, address: string): Contact {
  return { name, address, addressKind: "aztec-l2" }
}

function tx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    action: "send",
    token: { address: "0xt", name: "USDC", symbol: "USDC", decimals: 6, logo: "", amount: 1, price: 1 },
    timestamp: 1,
    status: "success",
    txHash: "0xhash1",
    kind: "send",
    ...overrides,
  } as Transaction
}

function deposit(overrides: Partial<DepositRecord> = {}): DepositRecord {
  return {
    depositAddress: "0xDEP01",
    l1TxHash: "0xl1",
    l1ChainId: 1,
    amount: "1.0",
    tokenSymbol: "USDC",
    walletAddress: "0xw",
    phase: "done",
    startTime: 1,
    endTime: 2,
    ...overrides,
  } as DepositRecord
}

function withdrawal(overrides: Partial<WithdrawalRecord> = {}): WithdrawalRecord {
  return {
    localId: "wd-1",
    recipient: "0x1234567890abcdef1234567890abcdef12345678",
    recipientProvenance: "saved-recipient",
    amount: "1.0",
    tokenSymbol: "USDC",
    phase: "done",
    startTime: 1,
    endTime: 2,
    ...overrides,
  } as WithdrawalRecord
}

async function makeSource(opts: {
  account?: AccountState | undefined
  contacts?: Contact[]
  transactions?: Transaction[]
  deposits?: DepositRecord[]
  withdrawals?: WithdrawalRecord[]
  now?: () => number
}) {
  resetStores()
  const adapter = new InMemoryStorage()
  const contactStore = ContactStorage.get(adapter)
  if (opts.contacts?.length) await contactStore.addEntries(opts.contacts)
  const depositStore = DepositStorage.get(adapter)
  for (const record of opts.deposits ?? []) await depositStore.insertIfAbsent(record)
  const withdrawalStore = WithdrawalStorage.get(adapter)
  for (const record of opts.withdrawals ?? []) await withdrawalStore.insertIfAbsent(record)

  const txStore = new FakeTransactionStore(opts.transactions ?? [])
  const accountStore = new FakeAccountStore(
    "account" in opts ? opts.account : account(),
  )

  const source = new WalletStateSourceImpl(
    {
      contacts: contactStore,
      transactions: txStore,
      deposits: depositStore,
      withdrawals: withdrawalStore,
      account: accountStore,
      network,
    },
    opts.now,
  )
  return { source, contactStore, depositStore, withdrawalStore, txStore, accountStore }
}

describe("WalletStateSource.collect", () => {
  beforeEach(resetStores)

  it("excludes pending/in-flight transactions and includes settled ones (incl. hashless failed)", async () => {
    const { source } = await makeSource({
      transactions: [
        tx({ txHash: "0xa", status: "success" }),
        tx({ txHash: "0xb", status: "failed" }),
        tx({ txHash: "0xc", status: "pending" }),
        tx({ txHash: "", status: "failed", endTime: 9 }), // hashless failed — settled
      ],
    })
    const bundle = await source.collect()
    const hashes = bundle.transactions.map((t) => t.txHash)
    expect(hashes).toEqual(["0xa", "0xb", ""])
  })

  it("projects the account slice to { completeAddress, name } only (no signKeyConfig)", async () => {
    const { source } = await makeSource({ account: account("Bob") })
    const bundle = await source.collect()
    expect(bundle.account).toEqual({ completeAddress: ADDRESS, name: "Bob" })
    expect(bundle.account as Record<string, unknown>).not.toHaveProperty("signKeyConfig")
  })

  it("emits a null account slice when no account exists", async () => {
    const { source } = await makeSource({ account: undefined })
    const bundle = await source.collect()
    expect(bundle.account).toBeNull()
  })

  it("surfaces only terminal bridge records and stamps exportedAtNs from now()", async () => {
    const { source } = await makeSource({
      now: () => 1000,
      deposits: [deposit({ depositAddress: "0xD1", phase: "done" })],
      withdrawals: [
        withdrawal({ localId: "wd-done", phase: "done" }),
        withdrawal({ localId: "wd-inflight", phase: "awaiting_proven", endTime: undefined }),
      ],
    })
    const bundle = await source.collect()
    expect(bundle.v).toBe(1)
    expect(bundle.exportedAtNs).toBe(1000 * 1_000_000)
    // `listTerminal()` returns records as-stored — the field casing is
    // preserved (only the persistence key is lowercased).
    expect(bundle.deposits.map((d) => d.depositAddress)).toEqual(["0xD1"])
    expect(bundle.withdrawals.map((w) => w.localId)).toEqual(["wd-done"])
  })

  it("copies the live contacts array so later mutations don't alter the bundle", async () => {
    const { source, contactStore } = await makeSource({
      contacts: [contact("Carol", "0xc1")],
    })
    const bundle = await source.collect()
    await contactStore.addEntry(contact("Dave", "0xd1"))
    expect(bundle.contacts.map((c) => c.name)).toEqual(["Carol"])
  })
})

describe("WalletStateSource.merge", () => {
  beforeEach(resetStores)

  it("inserts every slice on an empty device", async () => {
    const { source } = await makeSource({})
    const bundle: WalletStateBundle = {
      v: 1,
      exportedAtNs: 1,
      account: { completeAddress: ADDRESS, name: "Alice" },
      contacts: [contact("Carol", "0xc1"), contact("Dave", "0xd1")],
      transactions: [tx({ txHash: "0xa" }), tx({ txHash: "0xb" })],
      deposits: [deposit({ depositAddress: "0xD1" })],
      withdrawals: [withdrawal({ localId: "wd-1" })],
    }
    const report = await source.merge(bundle)
    expect(report).toEqual({ contacts: 2, transactions: 2, deposits: 1, withdrawals: 1 })
  })

  it("is idempotent — a second merge of the same bundle inserts nothing", async () => {
    const { source } = await makeSource({})
    const bundle: WalletStateBundle = {
      v: 1,
      exportedAtNs: 1,
      account: { completeAddress: ADDRESS, name: "Alice" },
      contacts: [contact("Carol", "0xc1")],
      transactions: [tx({ txHash: "0xa" })],
      deposits: [deposit({ depositAddress: "0xD1" })],
      withdrawals: [withdrawal({ localId: "wd-1" })],
    }
    await source.merge(bundle)
    const second = await source.merge(bundle)
    expect(second).toEqual({ contacts: 0, transactions: 0, deposits: 0, withdrawals: 0 })
  })

  it("inserts only the net-new rows on a partially-populated device", async () => {
    const { source } = await makeSource({
      contacts: [contact("Carol", "0xc1")],
      transactions: [tx({ txHash: "0xa" })],
      deposits: [deposit({ depositAddress: "0xD1" })],
    })
    const bundle: WalletStateBundle = {
      v: 1,
      exportedAtNs: 1,
      account: { completeAddress: ADDRESS, name: "Alice" },
      contacts: [contact("Carol", "0xc1"), contact("Dave", "0xd1")], // Carol overlaps
      transactions: [tx({ txHash: "0xa" }), tx({ txHash: "0xb" })], // 0xa overlaps
      deposits: [deposit({ depositAddress: "0xD1" }), deposit({ depositAddress: "0xD2" })],
      withdrawals: [withdrawal({ localId: "wd-1" })],
    }
    const report = await source.merge(bundle)
    expect(report).toEqual({ contacts: 1, transactions: 1, deposits: 1, withdrawals: 1 })
  })

  it("rejects a null-account bundle as corrupt and merges nothing (R7a)", async () => {
    const { source, depositStore } = await makeSource({})
    const bundle: WalletStateBundle = {
      v: 1,
      exportedAtNs: 1,
      account: null,
      contacts: [contact("Carol", "0xc1")],
      transactions: [],
      deposits: [deposit({ depositAddress: "0xD1" })],
      withdrawals: [],
    }
    await expect(source.merge(bundle)).rejects.toBeInstanceOf(WalletStateBindingError)
    await depositStore.load()
    expect(depositStore.list()).toHaveLength(0)
  })

  it("rejects a foreign-account bundle as corrupt and merges nothing (R7a)", async () => {
    const { source, depositStore } = await makeSource({ account: account("Alice") })
    const bundle: WalletStateBundle = {
      v: 1,
      exportedAtNs: 1,
      account: { completeAddress: "0xSOMEONE_ELSE", name: "Mallory" },
      contacts: [],
      transactions: [],
      deposits: [deposit({ depositAddress: "0xD1" })],
      withdrawals: [],
    }
    await expect(source.merge(bundle)).rejects.toBeInstanceOf(WalletStateBindingError)
    await depositStore.load()
    expect(depositStore.list()).toHaveLength(0)
  })

  it("adopts the backed-up account name when the on-device name is default/empty (O4)", async () => {
    const { source, accountStore } = await makeSource({ account: account("") })
    await source.merge({
      v: 1,
      exportedAtNs: 1,
      account: { completeAddress: ADDRESS, name: "Restored Name" },
      contacts: [],
      transactions: [],
      deposits: [],
      withdrawals: [],
    })
    expect(accountStore.peek()?.name).toBe("Restored Name")
  })

  it("keeps the on-device account name when it is a non-default rename (O4)", async () => {
    const { source, accountStore } = await makeSource({ account: account("My Custom Name") })
    await source.merge({
      v: 1,
      exportedAtNs: 1,
      account: { completeAddress: ADDRESS, name: "Backup Name" },
      contacts: [],
      transactions: [],
      deposits: [],
      withdrawals: [],
    })
    expect(accountStore.peek()?.name).toBe("My Custom Name")
  })
})

describe("WalletStateSource.previewMerge", () => {
  beforeEach(resetStores)

  it("writes nothing and its counts equal the subsequent merge's report", async () => {
    const { source, depositStore, withdrawalStore, txStore, contactStore } = await makeSource({
      contacts: [contact("Carol", "0xc1")],
      transactions: [tx({ txHash: "0xa" })],
      deposits: [deposit({ depositAddress: "0xD1" })],
    })
    const bundle: WalletStateBundle = {
      v: 1,
      exportedAtNs: 1,
      account: { completeAddress: ADDRESS, name: "Alice" },
      contacts: [contact("Carol", "0xc1"), contact("Dave", "0xd1"), contact("Erin", "0xe1")],
      transactions: [tx({ txHash: "0xa" }), tx({ txHash: "0xb" }), tx({ txHash: "0xc" })],
      deposits: [deposit({ depositAddress: "0xD1" }), deposit({ depositAddress: "0xD2" })],
      withdrawals: [withdrawal({ localId: "wd-1" }), withdrawal({ localId: "wd-2" })],
    }
    const preview = await source.previewMerge(bundle)

    // No writes happened during preview.
    await depositStore.load()
    await withdrawalStore.load()
    expect(depositStore.list()).toHaveLength(1)
    expect(withdrawalStore.list()).toHaveLength(0)
    expect(txStore.rows).toHaveLength(1)
    expect(await contactStore.getEntries()).toHaveLength(1)

    const report = await source.merge(bundle)
    expect(preview).toEqual(report)
    expect(report).toEqual({ contacts: 2, transactions: 2, deposits: 1, withdrawals: 2 })
  })

  it("rejects a foreign-account bundle as corrupt (R7a) without computing a diff", async () => {
    const { source } = await makeSource({ account: account("Alice") })
    await expect(
      source.previewMerge({
        v: 1,
        exportedAtNs: 1,
        account: { completeAddress: "0xOTHER", name: "Mallory" },
        contacts: [],
        transactions: [],
        deposits: [],
        withdrawals: [],
      }),
    ).rejects.toBeInstanceOf(WalletStateBindingError)
  })
})

describe("WalletStateSource round-trip", () => {
  beforeEach(resetStores)

  it("collect → seal → open → merge restores into an equivalent store state", async () => {
    const KEY = new Uint8Array(32).fill(7)
    const src = await makeSource({
      now: () => 1000,
      contacts: [contact("Carol", "0xc1")],
      transactions: [
        tx({ txHash: "0xa", status: "success" }),
        tx({ txHash: "", status: "failed", endTime: 5 }),
        tx({ txHash: "0xpending", status: "pending" }), // excluded by collect
      ],
      deposits: [deposit({ depositAddress: "0xD1", phase: "done" })],
      withdrawals: [withdrawal({ localId: "wd-1", phase: "done" })],
    })

    const bundle = await src.source.collect()
    const sealed = sealBundle(KEY, bundle)
    const reopened = openBundle<WalletStateBundle>(KEY, sealed)
    expect(reopened).not.toBeNull()

    // Fresh device with the same account → merge the reopened bundle.
    const dest = await makeSource({ account: account("Alice") })
    const report = await dest.source.merge(reopened as WalletStateBundle)

    // 1 contact, 2 settled tx (pending excluded), 1 deposit, 1 withdrawal.
    expect(report).toEqual({ contacts: 1, transactions: 2, deposits: 1, withdrawals: 1 })
    expect((await dest.source.collect()).transactions.map((t) => t.txHash).sort()).toEqual([
      "",
      "0xa",
    ])
  })
})
