// @vitest-environment node
/** The feed's sources: the stores every feed reads, as one value. */
import { describe, expect, it, vi } from "vitest"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import type { OldVersionWithdrawal } from "../../src/core/migration/OldVersionWithdrawalStorage"
import { UpgradeActivity, type UpgradeBatchItem } from "../../src/core/migration/upgradeActivity"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"
import type { BridgeInRecord } from "../../src/core/services/crossChain/types"
import type { SipaProcessingState } from "../../src/core/services/deposits/sipaProcessing"
import type { BackupRotationRecord } from "../../src/engine/backupRotations"
import { scannedRow } from "../../src/core/services/transactions/TransferEventScanner"
import { openDatabase } from "../../src/engine/database"
import {
  activityReads,
  contactActivity,
  feedBase,
  feedSources,
  mergedRows,
  openRequests,
  upgradesStore,
} from "../../src/engine/feedSources"
import { memoryBackend } from "../../src/engine/memoryBackend"
import type { MoveRecord } from "../../src/engine/moveTransition"
import type { OperationRecord } from "../../src/engine/operationTransition"
import type { PaylinkRecord } from "../../src/engine/paylinkTransition"
import type { RecordSet } from "../../src/engine/persistentStore"
import { createPaylinks } from "../../src/engine/paylinks"
import type { PaymentRequest, Requests, StoredRequest } from "../../src/engine/requests"
import type { SipaDeposit, SipaDeposits } from "../../src/engine/sipaDeposits"
import { memoryStore } from "../../src/engine/store"
import { createTransfers, type Transfers } from "../../src/engine/transfers"
import type { Withdrawals } from "../../src/engine/withdrawals"
import type { Transaction } from "../../src/types/transactions"

const NOW = 1_800_000_000_000
const set = <R>(
  records: R[],
  state: { loaded?: boolean; failed?: boolean } = {},
): RecordSet<R> => ({
  records,
  loaded: true,
  failed: false,
  ...state,
})
const row = (id: string, memo = "") => ({ id, memo } as unknown as Transaction)
const fixed = <T>(value: T) => memoryStore(value).readonly

describe("mergedRows", () => {
  it("lists each record once, at its first place with the last read's copy", () => {
    const merged = mergedRows([
      fixed(set([row("a", "stored"), row("b")])),
      fixed(set([row("c"), row("a", "sent")])),
    ]).get()
    expect(merged.records).toEqual([row("a", "sent"), row("b"), row("c")])
  })

  it.each([
    ["every read loaded", [{}, {}], { loaded: true, failed: false }],
    ["a read loads", [{}, { loaded: false }], { loaded: false, failed: false }],
    ["a read failed", [{ loaded: false, failed: true }, {}], { loaded: false, failed: true }],
  ])("reports the reads' state when %s", (_, states, expected) => {
    const merged = mergedRows(states.map((state) => fixed(set<Transaction>([], state)))).get()
    expect({ loaded: merged.loaded, failed: merged.failed }).toEqual(expected)
  })
})

const requests = [{ id: "r1" }] as unknown as PaymentRequest[]
const withdrawals = { records: [{ localId: "w1" }] as WithdrawalRecord[], hydrated: true }
const bridgeIns = { records: [{ id: "b1" }] as unknown as BridgeInRecord[], hydrated: true }
const deposits = set([{ sipaAddress: "0xd" }] as unknown as SipaDeposit[])
const links = set([{ id: "l1" }] as unknown as PaylinkRecord[])
const operations = set([{ operationId: "o1" }] as unknown as OperationRecord[])
const moves = set([{ id: "m1" }] as unknown as MoveRecord[])
const processing = new Map([["0xd", { kind: "waiting" } as unknown as SipaProcessingState]])
const upgrades = {
  items: [{ id: "u1" }] as UpgradeBatchItem[],
  recipients: new Set(["0xr"]),
  loaded: true,
}
const oldVersions = [{ id: "v1" }] as unknown as OldVersionWithdrawal[]
const rotations = [{ id: "x1" }] as unknown as BackupRotationRecord[]

/** A base whose every slot holds one record. */
const base = ({
  rotationsRead = set(rotations),
  requestsLoaded = true,
  movesReplayed = false,
  catchingUp = true,
} = {}) =>
  feedBase(
    { view: fixed(requests), loaded: fixed(requestsLoaded) },
    { list: fixed(withdrawals) },
    { view: fixed(deposits) },
    { list: fixed(bridgeIns) },
    fixed(processing),
    { view: fixed(links) },
    { view: fixed(operations) },
    { view: fixed(moves) },
    fixed(movesReplayed),
    {
      upgrades: fixed({ loaded: true, value: upgrades }),
      oldVersionWithdrawals: fixed({ records: oldVersions, hydrated: true }),
    },
    fixed(rotationsRead),
    fixed(catchingUp),
    fixed(NOW),
  )

describe("feedBase", () => {
  it("reads each slot into its source", () => {
    expect(base().get()).toEqual({
      links,
      operations,
      requests,
      requestsLoaded: true,
      deposits,
      withdrawals,
      bridgeIns,
      upgrades,
      moves,
      movesReplayed: false,
      oldVersionWithdrawals: oldVersions,
      processing,
      rotations,
      catchingUp: true,
      now: NOW,
    })
  })

  it.each([
    ["loading", set(rotations, { loaded: false })],
    ["failed", set(rotations, { failed: true })],
  ])("reads rotations that are %s as unread", (_, read) => {
    expect(base({ rotationsRead: read }).get().rotations).toBe("unread")
  })

  it.each(["requestsLoaded", "movesReplayed", "catchingUp"] as const)(
    "reads %s from its own slot",
    (flag) => {
      const flags = { requestsLoaded: false, movesReplayed: false, catchingUp: false, [flag]: true }
      const { requestsLoaded, movesReplayed, catchingUp } = base(flags).get()
      expect({ requestsLoaded, movesReplayed, catchingUp }).toEqual(flags)
    },
  )
})

describe("feedSources", () => {
  it("lists the rows beside the base's sources", () => {
    const rows = memoryStore(set([row("a")]))
    const feed = feedSources(base(), rows.readonly)
    rows.set(set([row("a"), row("b")]))
    expect(feed.get()).toEqual({ ...base().get(), rows: set([row("a"), row("b")]) })
  })
})

const RUN = "metadata-migration/0xnew/0xold/0xaccount"

/** Storage over one map, so two activities can share what it holds. */
const storageOver = (items: Map<string, string>) => ({
  getItem: async (key: string) => items.get(key) ?? null,
  setItem: async (key: string, value: string) => void items.set(key, value),
})

describe("upgradesStore", () => {
  it("loads the runs' batches once it is built, with no change reported", async () => {
    const saved = new Map<string, string>()
    const batch: MigrationFundingBatch = {
      binding: "b",
      recipient: "0xsipa",
      amount: "100",
      exitFee: "1",
      fromBlock: "1",
      createdAt: 10,
      sourceSelection: ["n"],
      broadcastTx: "0xa",
    }
    saved.set(RUN, JSON.stringify({ phase: "recovering", plan: JSON.stringify({}) }))
    saved.set(`${RUN}/source/remaining-0`, JSON.stringify(batch))
    await UpgradeActivity.get(storageOver(saved)).addRun(RUN)

    const store = upgradesStore(UpgradeActivity.get(storageOver(saved)))
    store.subscribe(() => {})

    await vi.waitFor(() => expect(store.get().value.loaded).toBe(true))
    expect(store.get().value.items.map((item) => item.id)).toEqual(["remaining-0"])
  })
})

describe("openRequests", () => {
  const TOKEN = "0x" + "aa".repeat(32)
  const asked = (over: Partial<StoredRequest>): StoredRequest => ({
    id: "0x01",
    contactTag: "alice",
    amount: 1,
    asset: "DAI",
    direction: "outgoing",
    status: "pending",
    createdAt: 0,
    kind: "contact",
    amountAtomic: "1000000",
    tokenDecimals: 6,
    tokenAddress: TOKEN,
    ...over,
  })

  it("reads a request paid by the scanned receive or this device's send carrying its id", async () => {
    const db = openDatabase(memoryBackend())
    const transfers = createTransfers({ db, now: () => NOW })
    const send = {
      operationId: "o1",
      kind: "send",
      state: "sent",
      txHash: "0xsend",
      startedAt: NOW,
      payload: { networkId: "net", amountAtomic: "1", to: "0xbob", requestId: "0x02" },
    } as unknown as OperationRecord
    const reads = activityReads(transfers, createPaylinks({ db, transfers }), {
      view: fixed(set([send])),
    })
    const requests = openRequests({ db, reads, sipaDeposits: { view: fixed(set([])) } })
    await requests.add(asked({ id: "0x01" }))
    await requests.add(asked({ id: "0x02", contactTag: "bob", direction: "incoming" }))
    await requests.add(asked({ id: "0x03" }))
    await transfers.record(
      scannedRow({
        txHash: "0xpaid",
        from: "alice",
        senderL2Address: "0xalice",
        to: "me",
        token: {
          address: TOKEN,
          name: "DAI",
          symbol: "DAI",
          decimals: 6,
          logo: "",
          amount: 1,
          price: 1,
        },
        timestamp: NOW,
        requestId: "0x01",
        networkId: "net",
        amountAtomic: 1_000_000n,
      }),
    )
    const status = Object.fromEntries((await requests.all()).map((r) => [r.id, r.status]))
    expect(status).toEqual({ "0x01": "fulfilled", "0x02": "fulfilled", "0x03": "pending" })
  })
})

describe("contactActivity", () => {
  it("merges the newest transfers with the feed's, and passes the other records through", () => {
    const where = vi.fn(() => memoryStore(set([row("a"), row("b")])))
    const requests = [{ id: "r1" }] as PaymentRequest[]
    const deposits = [{ sipaAddress: "0xd" }] as unknown as SipaDeposit[]
    const burns = [{ localId: "w1" }] as WithdrawalRecord[]
    const sources = contactActivity(
      { where } as unknown as Transfers,
      { transfers: memoryStore(set([row("b"), row("c")])) },
      { view: memoryStore(requests), settled: memoryStore(true) } as unknown as Requests,
      {
        list: memoryStore({ records: burns, hydrated: true }),
        settled: memoryStore(true),
      } as unknown as Withdrawals,
      { view: memoryStore(set(deposits)) } as unknown as SipaDeposits,
    ).get()
    expect(where).toHaveBeenCalledWith("time", { reverse: true, limit: 100 })
    expect(sources.transactions?.map((t) => t.id)).toEqual(["a", "b", "c"])
    expect([sources.requests, sources.sipaDeposits, sources.withdrawals]).toEqual([
      requests,
      deposits,
      burns,
    ])
  })

  const read = { records: [], loaded: true, failed: false }
  const unread = { records: [], loaded: false, failed: false }
  const failed = { records: [], loaded: false, failed: true }
  const all = { transfers: read, own: read, deposits: read, requests: true, burns: true }

  it.each([
    ["every source is read", all, true],
    ["reads failed", { ...all, transfers: failed, deposits: failed }, true],
    ["transfers load", { ...all, transfers: unread }, false],
    [
      "this device's transfers failed and the rest load",
      { ...all, own: failed, transfers: unread },
      false,
    ],
    ["deposits load", { ...all, deposits: unread }, false],
    ["requests load", { ...all, requests: false }, false],
    ["withdrawals load", { ...all, burns: false }, false],
  ])("hydrated while %s", (_, state, hydrated) => {
    const sources = contactActivity(
      { where: () => memoryStore<RecordSet<Transaction>>(state.transfers) } as unknown as Transfers,
      { transfers: memoryStore<RecordSet<Transaction>>(state.own) },
      {
        view: memoryStore([]),
        settled: memoryStore(state.requests),
      } as unknown as Requests,
      {
        list: memoryStore({ records: [], hydrated: state.burns }),
        settled: memoryStore(state.burns),
      } as unknown as Withdrawals,
      { view: memoryStore<RecordSet<SipaDeposit>>(state.deposits) } as unknown as SipaDeposits,
    ).get()
    expect(sources.hydrated).toBe(hydrated)
  })
})
