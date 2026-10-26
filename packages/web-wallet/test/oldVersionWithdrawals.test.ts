import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  records: new Map<string, unknown>(),
  upsert: vi.fn(),
  noted: vi.fn(),
  /** The refund nullifier each L1 transaction ran. */
  ran: new Map<string, string>(),
}))
vi.mock("@oxide/l1-contracts", () => ({ OxidePortalAbi: [] }))
vi.mock("@obsidion/front-core", () => ({
  OldVersionWithdrawalStorage: class {
    load = async () => {}
    get = (id: string) => m.records.get(id) ?? null
    put = async (record: { id: string }) => {
      m.records.set(record.id, record)
      return record
    }
    update = async (id: string, change: (record: unknown) => unknown) => {
      const next = change(m.records.get(id))
      m.records.set(id, next)
      return next
    }
  },
  AppNotificationStore: { get: () => ({ load: async () => {}, upsert: m.upsert }) },
  useCachedRecords: () => ({ records: [], hydrated: true }),
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../src/config/oxideTuple", () => ({
  l1PublicClient: () => ({
    getBlockNumber: async () => 25_000n,
    getContractEvents: async ({ args }: { args: { nullifier: string[] } }) =>
      [...m.ran]
        .filter(([, id]) => args.nullifier.includes(id))
        .map(([transactionHash]) => ({ transactionHash })),
  }),
}))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/features/savings/savingsMoveStore", () => ({ noteRefundedSavingsMoves: m.noted }))

const { settleOldVersionWithdrawal } = await import(
  "../src/features/withdraw/oldVersionWithdrawals"
)

const TO = `0x${"f1".repeat(20)}`
const record = {
  id: "w1",
  startTime: 1,
  to: TO,
  feeUsd: String(2n * 10n ** 17n),
  fromBlock: "10",
  allSent: true,
  phase: "sending",
  refunds: [
    {
      portal: "0xold",
      ids: ["a"],
      deposits: [{ leafIndex: "7", amount: "1" }],
      usd: String(1965n * 10n ** 16n),
      l2TxHash: "0x01",
    },
    { portal: "0xold", ids: ["b", "c"], usd: String(965n * 10n ** 16n), l2TxHash: "0x02" },
  ],
}

beforeEach(() => {
  m.records = new Map([["w1", record]])
  m.ran = new Map()
  m.upsert.mockReset()
  m.noted.mockReset()
})

describe("following a withdrawal of old-version funds", () => {
  it("stays pending until the portal ran every refund, then notifies with the total", async () => {
    m.ran.set("0xaaa", "a")
    expect(await settleOldVersionWithdrawal("w1")).toMatchObject({
      phase: "sending",
      refunds: [{ l1TxHash: "0xaaa" }, { ids: ["b", "c"] }],
    })
    expect(m.upsert).not.toHaveBeenCalled()
    // The Savings moves whose deposits the refund returned end as recovered.
    expect(m.noted).toHaveBeenCalledWith([{ leafIndex: "7", amount: "1" }], TO, "0xaaa")

    m.ran.set("0xbbb", "c")
    expect(await settleOldVersionWithdrawal("w1")).toMatchObject({
      phase: "done",
      refunds: [{ l1TxHash: "0xaaa" }, { l1TxHash: "0xbbb" }],
    })
    expect(m.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Withdrawn to Ethereum",
        description: "$29.30 to 0xf1f1f…1f1F1",
        pending: false,
        target: { type: "withdraw.oldVersion", id: "w1" },
      }),
    )
  })

  it("ends a withdrawal whose broadcasts L2 dropped as failed, freeing its funds", async () => {
    const dropped = async () => "dropped" as const
    expect(await settleOldVersionWithdrawal("w1", dropped)).toMatchObject({
      phase: "failed",
      refunds: [{ dropped: true }, { dropped: true }],
    })
    expect(m.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Withdrawal didn't go through", severity: "error" }),
    )
  })

  it("keeps a refund the run adds during a check, and stays pending until the run sent its last", async () => {
    m.ran.set("0xaaa", "a")
    m.ran.set("0xbbb", "b")
    m.records.set("w1", { ...record, allSent: false })
    const settling = settleOldVersionWithdrawal("w1")
    // The run sends a third refund while the check reads L1.
    const third = { portal: "0xold", ids: ["d"], usd: "1", l2TxHash: "0x03" }
    m.records.set("w1", { ...record, allSent: false, refunds: [...record.refunds, third] })
    expect(await settling).toMatchObject({
      phase: "sending",
      refunds: [{ l1TxHash: "0xaaa" }, { l1TxHash: "0xbbb" }, { ids: ["d"] }],
    })
  })
})
