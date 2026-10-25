import { describe, expect, it, vi } from "vitest"
import type { SourceTransfer } from "@obsidion/core/types"
import {
  AccountStorage,
  globalEventEmitter,
  HISTORIC_REPLAY_DONE_KEY,
  historicTransferSource,
  replayHistoricDeposits,
  replayHistoricTransfers,
  replayHistoricWithdrawals,
  setActiveNetworkId,
  SIPADepositStore,
  TransactionStorage,
  WithdrawalStorage,
  type HistoricTransferReplayDeps,
  type SIPADepositRecord,
  type WithdrawalRecord,
} from "../../src/core"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../__test-helpers__/resetSingleton"

const ME = "0x" + "aa".repeat(32)
const ALICE = "0x" + "bb".repeat(32)
const BOB = "0x" + "cc".repeat(32)
const OLD = "0xold"
const TOKEN = { address: "0x" + "11".repeat(32), symbol: "DAI", decimals: 18 }

const transfer = (overrides: Partial<SourceTransfer>): SourceTransfer => ({
  txHash: "0x" + "01".repeat(32),
  from: ALICE,
  to: ME,
  amount: "5000000000000000000",
  blockNumber: 10,
  timestampMs: 10_000,
  senderTag: "alice",
  ...overrides,
})

function setup(transfers: SourceTransfer[]) {
  resetSingleton(AccountStorage as unknown as { instance: AccountStorage | null })
  resetSingleton(TransactionStorage as unknown as { instance: TransactionStorage | null })
  setActiveNetworkId("0xactive")
  const storage = new InMemoryStorageAdapter()
  AccountStorage.get(storage)
  const transactions = TransactionStorage.get(storage)
  const deps: HistoricTransferReplayDeps = {
    storage,
    transactionStore: transactions,
    tags: { resolveL2: async (tag) => (tag === "alice" ? { l2Address: ALICE } : null) },
    contacts: { findByL2Address: async () => null, registerL2: async () => {} },
    token: TOKEN,
    networkId: OLD,
    context: { accountAddress: ME, accountTag: "me" },
    transfers: vi.fn(async () => transfers),
  }
  return { storage, transactions, deps }
}

const marker = `${HISTORIC_REPLAY_DONE_KEY}/transfers/${OLD}/${TOKEN.address}/${ME}`

describe("historicTransferSource", () => {
  it("serves the transfers as a frozen chain: head, ranges and block times", async () => {
    const source = historicTransferSource([
      transfer({ blockNumber: 3, timestampMs: 3_000 }),
      transfer({ txHash: "0x02", blockNumber: 42, timestampMs: 42_000 }),
    ])
    expect(await source.headBlock()).toBe(42)
    expect((await source.listIncoming(1, 42)).map((t) => t.blockNumber)).toEqual([3])
    expect((await source.listIncoming(42, 43)).map((t) => t.blockNumber)).toEqual([42])
    expect(await source.blockTimestampMs(42)).toBe(42_000)
    expect(await source.blockTimestampMs(7)).toBeUndefined()
  })
})

describe("replayHistoricTransfers", () => {
  it("files the retired network's transfers as the live scan would, silently, and leaves a marker", async () => {
    const announced = vi.spyOn(globalEventEmitter, "emitIncomingTransfer")
    const { storage, transactions, deps } = setup([
      transfer({}),
      transfer({
        txHash: "0x" + "02".repeat(32),
        from: ME,
        to: BOB,
        blockNumber: 20,
        timestampMs: 20_000,
        senderTag: undefined,
      }),
    ])

    expect(await replayHistoricTransfers(deps)).toBe(true)

    const rows = await transactions.getTransactions()
    expect(rows.map((r) => [r.action, r.networkId, r.timestamp])).toEqual([
      ["receive", OLD, 10_000],
      ["send", OLD, 20_000],
    ])
    expect(rows[0]).toMatchObject({ from: "alice", to: "me", status: "success" })
    expect(rows[1]).toMatchObject({ from: "me", to: BOB })
    expect(announced).not.toHaveBeenCalled()
    expect(await storage.getItem(marker)).not.toBeNull()
    expect(
      await storage.getItem(`@obsidion/transfer-scan/cursor/v1/${OLD}/${TOKEN.address}/${ME}`),
    ).toBe("20")
    expect(await replayHistoricTransfers(deps)).toBeNull()
    expect(deps.transfers).toHaveBeenCalledTimes(1)
    announced.mockRestore()
  })

  it("skips a row already here and marks an empty history done", async () => {
    const { storage, transactions, deps } = setup([transfer({})])
    await transactions.addIncomingTokenTransaction({
      txHash: "0x" + "01".repeat(32),
      from: "alice",
      senderL2Address: ALICE,
      to: "me",
      token: { ...TOKEN, name: "DAI", logo: "", price: 1, amount: 5, hasUnknownAmount: false },
      timestamp: 1,
    })
    expect(await replayHistoricTransfers(deps)).toBe(true)
    expect(await transactions.getTransactions()).toHaveLength(1)

    const empty = setup([])
    expect(await replayHistoricTransfers(empty.deps)).toBe(true)
    expect(await empty.storage.getItem(marker)).not.toBeNull()
    expect(await empty.transactions.getTransactions()).toEqual([])
  })

  it("runs the writes under holdSession", async () => {
    const { transactions, deps } = setup([transfer({})])
    let rowsWhenHeld = -1
    const holdSession = vi.fn(async <T>(fn: () => Promise<T>) => {
      rowsWhenHeld = (await transactions.getTransactions()).length
      return fn()
    })
    expect(await replayHistoricTransfers({ ...deps, holdSession })).toBe(true)
    expect(holdSession).toHaveBeenCalledTimes(1)
    expect(rowsWhenHeld).toBe(0)
    expect(await transactions.getTransactions()).toHaveLength(1)
  })

  it("leaves no marker when a write fails, so the next boot tries again", async () => {
    const { storage, deps } = setup([transfer({})])
    const failing = {
      ...deps,
      transactionStore: {
        hasTxHash: async () => false,
        addIncomingTokenTransaction: async () => {
          throw new Error("store write failed")
        },
      },
    }
    expect(await replayHistoricTransfers(failing)).toBe(false)
    expect(await storage.getItem(marker)).toBeNull()
  })
})

const recordDeps = (storage: InMemoryStorageAdapter, records: unknown[]) => ({
  storage,
  networkId: OLD,
  token: TOKEN.address,
  accountAddress: ME,
  records: vi.fn(async () => records),
})

const recordMarker = (kind: string) =>
  `${HISTORIC_REPLAY_DONE_KEY}/${kind}/${OLD}/${TOKEN.address}/${ME}`

const burn = (overrides: Partial<WithdrawalRecord>): WithdrawalRecord =>
  ({
    localId: "w1",
    l2TxHash: "0x" + "a1".repeat(32),
    withdrawalId: "0x" + "b1".repeat(32),
    phase: "l2_mined",
    startTime: 1_000,
    amount: "5",
    rebuilt: true,
    ...overrides,
  } as WithdrawalRecord)

describe("replayHistoricWithdrawals", () => {
  function setupWithdrawals(records: unknown[]) {
    resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
    setActiveNetworkId("0xactive")
    const storage = new InMemoryStorageAdapter()
    const store = WithdrawalStorage.get(storage)
    return { storage, store, deps: { ...recordDeps(storage, records), store } }
  }

  it("files each rebuilt burn at finalizing_l1 under the retired network, once", async () => {
    const { storage, store, deps } = setupWithdrawals([
      burn({}),
      burn({ localId: "w2", l2TxHash: "0x" + "a2".repeat(32) }),
      "not a record",
    ])
    const created = await replayHistoricWithdrawals(deps)
    expect(created?.map((r) => [r.localId, r.phase, r.networkId])).toEqual([
      ["w1", "finalizing_l1", OLD],
      ["w2", "finalizing_l1", OLD],
    ])
    expect(store.list()).toHaveLength(2)
    expect(await storage.getItem(recordMarker("withdrawals"))).not.toBeNull()
    expect(await replayHistoricWithdrawals(deps)).toBeNull()
    expect(deps.records).toHaveBeenCalledTimes(1)
  })

  it("skips a burn already here, and leaves no marker while one has no withdrawal id", async () => {
    const { storage, store, deps } = setupWithdrawals([
      burn({}),
      burn({ localId: "w2", l2TxHash: "0x" + "a2".repeat(32), withdrawalId: undefined }),
    ])
    await store.create(burn({ localId: "mine", phase: "done" }))
    expect(await replayHistoricWithdrawals(deps)).toEqual([])
    expect(store.list().map((r) => r.localId)).toEqual(["mine"])
    expect(await storage.getItem(recordMarker("withdrawals"))).toBeNull()
  })

  it("runs the writes under holdSession", async () => {
    const { store, deps } = setupWithdrawals([burn({})])
    const holdSession = vi.fn(<T>(fn: () => Promise<T>) => fn())
    expect(await replayHistoricWithdrawals({ ...deps, holdSession })).toHaveLength(1)
    expect(holdSession).toHaveBeenCalledTimes(1)
    expect(store.list()).toHaveLength(1)
  })
})

const deposit = (overrides: Partial<SIPADepositRecord>): SIPADepositRecord =>
  ({
    sipaAddress: "0xsipa1",
    recipientL2Address: ME,
    messageSecret: "s",
    recipientHash: "h",
    recoveryAddress: "0xrecover",
    l1ChainId: 1,
    amount: "100",
    tokenSymbol: "DAI",
    phase: "claimed",
    startTime: 1_000,
    replayed: true,
    ...overrides,
  } as SIPADepositRecord)

describe("replayHistoricDeposits", () => {
  function setupDeposits(records: unknown[]) {
    resetSingleton(SIPADepositStore as unknown as { instance: SIPADepositStore | null })
    setActiveNetworkId("0xactive")
    const storage = new InMemoryStorageAdapter()
    const store = SIPADepositStore.get(storage)
    return { storage, store, deps: { ...recordDeps(storage, records), store } }
  }

  it("files the settled deposits under the retired network and leaves the rest, once", async () => {
    const { storage, store, deps } = setupDeposits([
      deposit({}),
      deposit({ sipaAddress: "0xsipa2", phase: "swept" }),
      deposit({ sipaAddress: "0xsipa3", phase: "failed" }),
      42,
    ])
    expect(await replayHistoricDeposits(deps)).toBe(2)
    expect(store.list().map((r) => [r.sipaAddress, r.networkId])).toEqual([
      ["0xsipa1", OLD],
      ["0xsipa3", OLD],
    ])
    expect(await storage.getItem(recordMarker("deposits"))).not.toBeNull()
    expect(await replayHistoricDeposits(deps)).toBeNull()
    expect(deps.records).toHaveBeenCalledTimes(1)
  })

  it("skips a deposit already here", async () => {
    const { store, deps } = setupDeposits([deposit({ amount: "1" })])
    await store.create("0xsipa1", { ...deposit({}), amount: "100" })
    expect(await replayHistoricDeposits(deps)).toBe(0)
    expect(store.get("0xsipa1")?.amount).toBe("100")
  })
})
