/**
 * Which burns the Task requests a release for, and from what: one whose request expired unrun, as
 * the next attempt, and a proven one whose record keeps no request. It builds a request from the
 * finalization data on record, else from the burn's recovery events. It leaves a released burn alone
 * and one the allowance does not cover waiting, and reads a fixed number of things a pass, taking
 * the burns in turn.
 */
import { MAX_SPONSORED_CALLS } from "@obsidion/sdk"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { UNRECORDED_REQUEST_WAIT_MS } from "../../../src/engine/deposits/broadcastRelays"
import { WalletError } from "../../../src/engine/errors"
import {
  MINUTE,
  OTHER_PORTAL,
  PORTAL,
  PROVEN_AT,
  provenBurn,
  requestId,
  txHash,
} from "./releaseFixtures"
import {
  DEADLINE,
  EXPIRED,
  REBUILT,
  RECOVERED,
  UNSERVED_PORTAL,
  batchHash,
  encoded,
  on,
  page,
  requested,
  resetWorld,
  stopPages,
  world,
} from "./releaseRequestsPage"

beforeEach(resetWorld)
afterEach(stopPages)

describe("releaseRequests", () => {
  it("asks nothing, and reads nothing, while every request can still run", async () => {
    world.clock = EXPIRED - 1
    const second = { requestId: requestId(2), deadline: DEADLINE, attempt: 1 }
    const p = await page([requested(1), requested(2, { relay: second })])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])
    expect(p.reads).toEqual({ rails: 0, l1Time: 0, deployments: [], spent: [], recovered: [] })
  })

  it("asks once for each request that L1 let expire, on a device whose clock is days ahead", async () => {
    world.ahead = 2 * 86_400_000
    world.clock = PROVEN_AT + world.ahead
    const p = await page([requested(1)])
    await p.pass()
    world.clock += 60 * MINUTE
    await p.pass()
    expect(p.sponsor.planned).toEqual([])

    world.clock = EXPIRED + world.ahead
    await p.pass()
    await p.settle(1, "included")
    await p.pass()
    world.clock += 60 * MINUTE
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 1 }]])
  })

  it("asks a proven burn no tx requested for its first request, once a relayer has had its time", async () => {
    world.clock = PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS - 1
    const p = await page([provenBurn(1)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])

    world.clock = PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 0 }]])
    expect(await p.request(1)).toMatchObject({ attempt: 0, txHash: batchHash(1) })
  })

  it("asks a rebuilt burn's first request from its recovery events, once this device has seen it proven for a relayer's time", async () => {
    world.clock = PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS - 1
    const p = await page([provenBurn(1, REBUILT)])
    p.chain.recovered.set(txHash(1), RECOVERED)
    await p.pass()
    // The burn is older than the wait, but its own request may still run.
    expect(p.sponsor.planned).toEqual([])
    expect(p.reads.recovered).toEqual([])

    world.clock = PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 0 }]])
    expect(p.sponsor.data.get("w1")).toBe(encoded(RECOVERED))
    expect(await p.request(1)).toMatchObject({ attempt: 0, txHash: batchHash(1) })
  })

  it("asks nothing for a rebuilt burn while the recovery events do not hold it, and asks for the rest", async () => {
    const p = await page([provenBurn(1, REBUILT), requested(2)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w2", attempt: 1 }]])
    expect((await p.record(1)).relay).toBeUndefined()

    // The PXE has synced the burn by a later pass.
    await p.settle(1, "included")
    p.chain.recovered.set(txHash(1), RECOVERED)
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 0 }])
  })

  it("saves the requests the allowance covers, and leaves the other burns waiting for it", async () => {
    const p = await page([1, 2, 3, 4].map((n) => requested(n)))
    for (const id of ["w2", "w4"]) p.sponsor.uncovered.add(id)
    await p.pass()
    expect(p.sponsor.sent).toEqual([batchHash(1)])
    expect(await p.request(1)).toMatchObject({ requestId: requestId(100), attempt: 1 })
    expect(await p.request(3)).toMatchObject({ requestId: requestId(101), attempt: 1 })
    for (const n of [2, 4]) expect((await p.record(n)).relay).toEqual(requested(n).relay)

    p.sponsor.uncovered.clear()
    await p.settle(1, "included")
    await p.pass()
    expect(p.sponsor.planned[1]!.map(({ localId }) => localId)).toEqual(["w2", "w4"])
    expect(p.sponsor.sent).toEqual([batchHash(1), batchHash(2)])
  })

  it("takes the burns in turn, so those the allowance never covers hold up no other", async () => {
    const all = Array.from({ length: 2 * MAX_SPONSORED_CALLS + 1 }, (_, i) => i + 1)
    const p = await page(all.map((n) => requested(n)))
    for (const n of all.slice(0, -1)) p.sponsor.uncovered.add(`w${n}`)
    await p.pass()
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    await p.pass()
    expect(p.sponsor.sent).toEqual([batchHash(3)])
    expect(await p.request(all.length)).toMatchObject({ txHash: batchHash(3) })
  })

  it("fails the pass while the rail refuses the batch, for the Runtime to retry on its backoff", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const p = await page([requested(1)])
    p.sponsor.refusal = new WalletError("sponsorship.feesTooHigh", "refused")
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    await vi.waitFor(() => expect(p.backoffs.entries.size).toBe(1))
  })

  it("leaves a burn a relayer released alone, and asks for the rest", async () => {
    const p = await page([requested(1), requested(2)])
    p.chain.spent.add((await p.record(1)).withdrawalId!)
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w2", attempt: 1 }]])
    expect((await p.record(1)).relay).toEqual(requested(1).relay)
  })

  it("reads a burn of another portal as released on that portal's reader", async () => {
    const p = await page([requested(1, { deployment: on(OTHER_PORTAL) }), requested(2)])
    p.chain.spentElsewhere.add((await p.record(1)).withdrawalId!)
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w2", attempt: 1 }]])
  })

  it.each([
    ["the user's own release is sent", { finalizeTxHash: `0x${"f1".repeat(32)}` }],
    ["the user's own recovery is sent", { recoveryTxHash: `0x${"f2".repeat(32)}` }],
    [
      "it is a link's and its record keeps no finalization data",
      { source: "paylink", finalizationRequest: undefined },
    ],
    ["its proof is still to come", { phase: "awaiting_proven" }],
  ] as const)("asks nothing for a burn when %s", async (_, over) => {
    const p = await page([requested(1, over)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])
  })

  it("asks nothing where the manifest has no withdrawal rails", async () => {
    const p = await page([requested(1)])
    p.state.rails = false
    await p.pass()
    expect(p.sponsor.planned).toEqual([])
    expect(p.reads.spent).toEqual([])
  })

  it("asks for the oldest burns a batch takes, within a fixed number of reads, and the rest once it lands", async () => {
    const burns = [
      // Two burns of a portal no relayer serves, the oldest of all.
      requested(1, { deployment: on(UNSERVED_PORTAL) }),
      requested(2, { deployment: on(UNSERVED_PORTAL) }),
      ...[3, 4, 5].map((n) => requested(n)),
      // Rebuilt burns whose own requests, made here, expired too.
      requested(6, REBUILT),
      ...[7, 8].map((n) => requested(n, { ...REBUILT, deployment: on(OTHER_PORTAL) })),
      requested(9, { deployment: on(OTHER_PORTAL) }),
    ]
    const p = await page(burns)
    for (const n of [6, 7, 8]) p.chain.recovered.set(txHash(n), RECOVERED)
    await p.pass()
    expect(p.sponsor.planned).toEqual([
      [3, 4, 5, 6, 7].map((n) => ({ localId: `w${n}`, attempt: 1 })),
    ])
    expect(p.sponsor.planned[0]).toHaveLength(MAX_SPONSORED_CALLS)
    // One read of the rails, one per portal the burns left, one per burn the batch takes, and
    // one more per rebuilt burn it takes.
    expect(p.reads.rails).toBe(1)
    expect([...p.reads.deployments].sort()).toEqual([PORTAL, OTHER_PORTAL, UNSERVED_PORTAL].sort())
    expect(p.reads.spent).toHaveLength(MAX_SPONSORED_CALLS)
    expect(p.reads.recovered).toEqual([txHash(6), txHash(7)])

    // Nothing is read while the batch may still land, whatever it holds.
    const read = structuredClone(p.reads)
    await p.pass()
    expect(p.reads).toEqual(read)
    expect(p.sponsor.planned).toHaveLength(1)

    await p.settle(1, "included")
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([8, 9].map((n) => ({ localId: `w${n}`, attempt: 1 })))
    expect(p.reads.recovered).toEqual([6, 7, 8].map(txHash))
    for (const n of [3, 4, 5, 6, 7]) expect((await p.record(n)).relay?.attempt).toBe(1)
  })
})
