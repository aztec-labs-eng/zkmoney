import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { bytesToHex } from "viem"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import type { PaymentRequest, StoredRequest } from "../../src/engine/requests"
import {
  createSplits,
  rebuildSplits,
  splitTransition,
  splitView,
  withSharePaidOutside,
  type FoundSplit,
  type SplitRecord,
} from "../../src/engine/splits"
import type { Split } from "../../src/core/split/splitCodec"
import { splitLinkKey } from "../../src/core/split/splitKeys"
import { splitShareRows } from "../../src/core/split/splitRequests"

const ALEX = "Alex Smith"
const token = { address: `0x${"ab".repeat(32)}`, decimals: 6, symbol: "USDC" }
const dinner: Split = {
  createdAt: 1_700_000_000_000,
  note: "Dinner",
  mineAtomic: 20_000_000n,
  shares: [
    { payer: { tag: "priya" }, amountAtomic: 20_000_000n, paidOutside: false },
    { payer: { name: ALEX }, amountAtomic: 20_000_000n, paidOutside: false },
  ],
  ways: [1],
  token,
}
const secret = new Fr(0x1234n)
const keyAt = (index: number) => splitLinkKey(secret, index)
const ctx = { requesterTag: "joe", networkId: "net", payDetailsSeed: "0x01" }

describe("splitTransition", () => {
  const held: SplitRecord = { index: 0, version: 2, ...dinner }

  it("lets only a newer version replace a split", () => {
    expect(
      splitTransition(held, { type: "found", index: 0, version: 2, ...dinner }),
    ).toBeUndefined()
    expect(splitTransition(held, { type: "found", index: 0, version: 3, ...dinner })).toEqual({
      index: 0,
      version: 3,
      ...dinner,
    })
  })
})

describe("splitShareRows", () => {
  it("asks a tag in zk.money and gives a name a link that shows the ways", () => {
    const [priya, alex] = splitShareRows({ index: 4, ...dinner }, keyAt(4), ctx)
    expect(priya).toMatchObject({
      kind: "contact",
      contactTag: "priya",
      amount: 20,
      amountAtomic: "20000000",
      split: { index: 4, share: 0 },
    })
    expect(priya).not.toHaveProperty("payDetails")
    expect(alex).toMatchObject({
      kind: "link",
      contactTag: "",
      payerName: ALEX,
      payDetails: { seed: "0x01", methods: [1] },
      split: { index: 4, share: 1 },
    })
    expect(priya!.id).not.toBe(alex!.id)
  })
})

describe("splitView", () => {
  const split: SplitRecord = { index: 0, version: 1, ...dinner }
  const rows = splitShareRows(split, keyAt(0), ctx)
  const read = (row: StoredRequest, status: PaymentRequest["status"]): PaymentRequest => ({
    ...row,
    status,
  })

  it("reads each share's status from its request", () => {
    const view = splitView(split, [read(rows[0]!, "fulfilled"), read(rows[1]!, "pending")])
    expect(view.shares.map((s) => s.status)).toEqual(["paid", "waiting"])
    expect(view.owedAtomic).toBe(40_000_000n)
    expect(view.paidAtomic).toBe(20_000_000n)
    expect(view.done).toBe(false)
  })

  it("counts a share marked paid outside zk.money as paid back", () => {
    const marked = { ...split, ...withSharePaidOutside(split, 1) }
    const view = splitView(marked, [read(rows[0]!, "fulfilled"), read(rows[1]!, "pending")])
    expect(view.shares[1]?.status).toBe("paidOutside")
    expect(view.paidAtomic).toBe(40_000_000n)
    expect(view.done).toBe(true)
  })

  it("does not count a declined share as paid back", () => {
    const view = splitView(split, [read(rows[0]!, "fulfilled"), read(rows[1]!, "declined")])
    expect(view.shares[1]?.status).toBe("declined")
    expect(view.paidCount).toBe(1)
    expect(view.paidAtomic).toBe(20_000_000n)
    expect(view.done).toBe(true)
  })

  it("keeps a share its payer says they paid another way to confirm until it reads paid", () => {
    const claimed = { ...read(rows[1]!, "pending"), claimedPaid: { by: "alex", at: 1 } }
    const view = splitView(split, [read(rows[0]!, "fulfilled"), claimed])
    expect(view.shares[1]?.status).toBe("toConfirm")
    expect(view.toConfirmCount).toBe(1)
    expect(view.paidCount).toBe(1)
    expect(view.done).toBe(false)
    const confirmed = splitView(split, [
      read(rows[0]!, "fulfilled"),
      { ...claimed, status: "fulfilled", paidOutside: true },
    ])
    expect(confirmed.shares[1]?.status).toBe("paidOutside")
    expect(confirmed.toConfirmCount).toBe(0)
    expect(confirmed.done).toBe(true)
  })
})

describe("rebuildSplits", () => {
  const published = (chain: Map<string, FoundSplit>) => (seed: Uint8Array) =>
    Promise.resolve(chain.get(bytesToHex(seed)) ?? null)
  const requests = () => {
    const rows = new Map<string, StoredRequest>()
    const marked: string[] = []
    return {
      rows,
      marked,
      addIfAbsent: async (row: StoredRequest) => {
        if (rows.has(row.id)) return { inserted: false }
        rows.set(row.id, row)
        return { inserted: true }
      },
      markPaidOutside: async (id: string) => {
        marked.push(id)
        return { applied: true }
      },
    }
  }

  it("finds a new device's splits past a gap and their shares' requests", async () => {
    const db = openDatabase(memoryBackend())
    const splits = createSplits({ db })
    const chain = new Map<string, FoundSplit>([
      [bytesToHex(keyAt(0).seed), { version: 1, ...dinner }],
      [bytesToHex(keyAt(2).seed), { version: 3, ...withSharePaidOutside(dinner, 1) }],
    ])
    const store = requests()
    const next = await rebuildSplits({
      db,
      read: published(chain),
      keyAt,
      splits,
      requests: store,
      shareRows: (split, key) => splitShareRows(split, key, ctx),
      now: () => dinner.createdAt,
    })
    expect(next).toBe(3)
    expect(splits.view.get().records.map((r) => [r.index, r.version])).toEqual([
      [0, 1],
      [2, 3],
    ])
    expect(store.rows.size).toBe(4)
    expect(store.marked).toEqual([splitShareRows({ index: 2, ...dinner }, keyAt(2), ctx)[1]!.id])
  })

  it("reads a recent split again for another device's change", async () => {
    const db = openDatabase(memoryBackend())
    const splits = createSplits({ db })
    await splits.apply({ type: "saved", index: 0, version: 1, operationId: "op", ...dinner })
    const chain = new Map<string, FoundSplit>([
      [bytesToHex(keyAt(0).seed), { version: 2, ...withSharePaidOutside(dinner, 0) }],
    ])
    const store = requests()
    await rebuildSplits({
      db,
      read: published(chain),
      keyAt,
      splits,
      requests: store,
      shareRows: (split, key) => splitShareRows(split, key, ctx),
      now: () => dinner.createdAt + 86_400_000,
    })
    expect(splits.view.get().records[0]?.version).toBe(2)
    expect(store.marked).toHaveLength(1)
  })
})
