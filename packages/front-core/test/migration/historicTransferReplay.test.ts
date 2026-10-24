import { describe, expect, it, vi } from "vitest"
import type { SourceTransfer } from "@obsidion/core/types"
import {
  AccountStorage,
  globalEventEmitter,
  HISTORIC_REPLAY_DONE_KEY,
  historicTransferSource,
  replayHistoricTransfers,
  setActiveNetworkId,
  TransactionStorage,
  type HistoricTransferReplayDeps,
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

const marker = `${HISTORIC_REPLAY_DONE_KEY}/${OLD}/${TOKEN.address}/${ME}`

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
