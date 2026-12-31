/**
 * What becomes of a batch the Task sends: its hash and requests are saved before the node takes it,
 * nothing more is asked while it may still land, and its burns are asked for again once it failed or
 * a prune dropped it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { UNRECORDED_REQUEST_WAIT_MS } from "../../../src/engine/deposits/broadcastRelays"
import { WalletError } from "../../../src/engine/errors"
import { FINALIZATION_REQUEST, requestId } from "./releaseFixtures"
import {
  DEADLINE,
  EXPIRED,
  batchHash,
  batchId,
  page,
  requested,
  resetWorld,
  stopPages,
  world,
} from "./releaseRequestsPage"

beforeEach(resetWorld)
afterEach(stopPages)

describe("releaseRequests, once a batch is asked for", () => {
  it("asks once for an expired request, as the next attempt, and nothing more once its batch lands", async () => {
    const p = await page([requested(1)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 1 }]])
    expect(p.sponsor.sent).toEqual([batchHash(1)])
    // Built from the data its record keeps: no recovery event is read.
    expect(p.sponsor.data.get("w1")).toBe(FINALIZATION_REQUEST)
    expect(p.reads.recovered).toEqual([])
    const request = { requestId: requestId(100), deadline: DEADLINE + 86_400, attempt: 1 }
    expect(await p.request(1)).toEqual({
      ...request,
      operationId: batchId(1),
      state: "sent",
      txHash: batchHash(1),
    })

    // While its tx is pending, a pass asks nothing more.
    await p.settle(1, "pending")
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)

    await p.settle(1, "included")
    expect(await p.request(1)).toMatchObject({ ...request, state: "settled" })
    // The request that landed can still run.
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)
  })

  it("saves a batch's hash and all its requests in one write, before the node takes its tx", async () => {
    const p = await page([requested(1), requested(2)])
    const commits: string[][] = []
    p.db.onCommit((ops) =>
      commits.push(ops.flatMap(([key, value]) => (value?.includes(batchId(1)) ? [key] : []))),
    )
    await p.pass()
    // The Operation begins on its own; its hash and the two requests commit together.
    expect(commits.map((keys) => keys.length)).toEqual([1, 3])
    const saved = { requestId: requestId(100), state: "sent", txHash: batchHash(1) }
    expect(p.sponsor.durable).toMatchObject([saved])
  })

  it("asks again as the same attempt once its batch failed", async () => {
    const p = await page([requested(1)])
    await p.pass()
    await p.settle(1, "dropped")
    await p.pass()
    expect(p.sponsor.planned).toEqual([
      [{ localId: "w1", attempt: 1 }],
      [{ localId: "w1", attempt: 1 }],
    ])
    expect(await p.request(1)).toMatchObject({
      requestId: requestId(200),
      attempt: 1,
      state: "sent",
      txHash: batchHash(2),
    })
  })

  it("asks again as the same attempt once a prune drops the tx it was included in", async () => {
    const p = await page([requested(1)])
    await p.pass()
    await p.settle(1, "included")
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)

    // The pruned tx may be included again until the chain says it dropped.
    await p.prune(1)
    expect(await p.request(1)).toMatchObject({ attempt: 1, state: "sent" })
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)

    await p.settle(1, "dropped")
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 1 }])
  })

  it("asks for another burn only once the batch in flight is included, final or not", async () => {
    const p = await page([
      requested(1),
      requested(2, { relay: undefined, phaseEnteredAt: world.clock }),
    ])
    await p.pass()
    world.clock += UNRECORDED_REQUEST_WAIT_MS
    await p.settle(1, "pending")
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)

    await p.settle(1, "included")
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w2", attempt: 0 }])
    expect(await p.request(1)).toMatchObject({ txHash: batchHash(1) })
  })

  it("asks again for an included request that expired before its tx was final", async () => {
    const p = await page([requested(1)])
    await p.pass()
    await p.settle(1, "included")
    world.clock = EXPIRED + 86_400_000
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 2 }])
  })

  it("starts no second batch while one is being proven", async () => {
    const p = await page([
      requested(1),
      requested(2, { relay: undefined, phaseEnteredAt: world.clock }),
    ])
    let proven!: () => void
    p.sponsor.whileProven = () => new Promise((resolve) => (proven = resolve))
    const first = p.pass()
    await vi.waitFor(() => expect(proven).toBeDefined())
    expect((await p.operations.get(batchId(1)))?.state).toBe("local")
    world.clock += UNRECORDED_REQUEST_WAIT_MS
    const second = p.pass()
    proven()
    await Promise.all([first, second])
    expect(p.sponsor.planned).toHaveLength(1)
  })

  it("asks nothing after a reload while the batch in flight may still land, or cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await (await page([requested(1)])).pass()
    // The batch's request has expired by now, though its tx may still land.
    world.clock = EXPIRED + 86_400_000
    const range = world.backend.range
    world.backend.range = (prefix, opts) =>
      prefix.includes("operations")
        ? Promise.reject(new WalletError("unknown", "read failed"))
        : range(prefix, opts)
    const unread = await page([])
    await unread.pass()
    expect(unread.sponsor.planned).toEqual([])

    world.backend.range = range
    const p = await page([])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])
    await p.settle(1, "included")
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 2 }]])
  })

  it.each([
    ["a reorg took one of its burns back", { phase: "l2_mined" }],
    [
      "the user released one of its burns",
      { phase: "finalizing_l1", finalizeTxHash: `0x${"f1".repeat(32)}` },
    ],
  ] as const)("sends no batch once %s while it was proven", async (_, fields) => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const p = await page([requested(1), requested(2)])
    p.sponsor.whileProven = () => p.store.apply("w2", { type: "patch", fields }).then(() => {})
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    // Neither the hash nor the first burn's request was saved.
    expect((await p.operations.get(batchId(1)))?.txHash).toBeUndefined()
    for (const n of [1, 2]) expect((await p.record(n)).relay).toEqual(requested(n).relay)

    p.sponsor.whileProven = async () => {}
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 1 }])
    expect(p.sponsor.sent).toEqual([batchHash(2)])
  })

  it("sends no batch whose Operation cannot take its hash", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const p = await page([requested(1)])
    p.sponsor.whileProven = () => p.operations.remove(batchId(1))
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    expect((await p.record(1)).relay).toEqual(requested(1).relay)
  })

  it("asks nothing while a proof runs, whatever became of the batch in flight", async () => {
    const p = await page([
      requested(1),
      requested(2, { relay: undefined, phaseEnteredAt: world.clock }),
    ])
    await p.pass()
    // The second burn is owed its first request by now.
    world.clock += UNRECORDED_REQUEST_WAIT_MS
    p.state.busy = true
    await p.settle(1, "included")
    await p.pass()
    expect(await p.request(1)).toMatchObject({ attempt: 1, state: "settled" })
    expect(p.sponsor.planned).toHaveLength(1)

    p.state.busy = false
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w2", attempt: 0 }])
  })
})
