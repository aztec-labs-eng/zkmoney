/**
 * Which burns the Task requests a release for, and from what: one whose request expired unrun, as
 * the next attempt, and a proven one whose record keeps no request. It builds a request from the
 * finalization data on record, else from the burn's recovery events. A pass requests one release at
 * most, taking the burns in turn. It leaves a released burn alone, goes on to the others when it
 * cannot request one, and reads a fixed number of things.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { UNRECORDED_REQUEST_WAIT_MS } from "../../../src/engine/deposits/broadcastRelays"
import { WalletError } from "../../../src/engine/errors"
import { OWED_BURNS_PER_PASS } from "../../../src/engine/withdrawals/releaseRequests"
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
  batchId,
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

  it.each([
    ["do not hold it", []],
    ["fail to read", [txHash(1)]],
  ])(
    "asks nothing for a rebuilt burn while its recovery events %s, and asks for the rest",
    async (_, unreadable) => {
      vi.spyOn(console, "warn").mockImplementation(() => {})
      const p = await page([provenBurn(1, REBUILT), requested(2)])
      p.chain.unreadable = new Set(unreadable)
      await p.pass()
      expect(p.sponsor.sent).toEqual(["w2"])
      expect((await p.record(1)).relay).toBeUndefined()

      // The PXE has synced the burn by a later pass.
      await p.settle(1, "included")
      p.chain.unreadable.clear()
      p.chain.recovered.set(txHash(1), RECOVERED)
      await p.pass()
      expect(p.sponsor.sent).toEqual(["w2", "w1"])
      expect(await p.request(1)).toMatchObject({ attempt: 0, txHash: batchHash(2) })
    },
  )

  it("asks for one burn a pass, the oldest first, each in a batch of its own", async () => {
    const p = await page([3, 1, 2].map((n) => requested(n)))
    await p.pass()
    expect(p.sponsor.sent).toEqual(["w1"])
    for (const n of [2, 3]) expect((await p.record(n)).relay).toEqual(requested(n).relay)

    await p.settle(1, "included")
    await p.passes(3)
    expect(p.sponsor.sent).toEqual(["w1", "w2", "w3"])
    for (const n of [1, 2, 3])
      expect(await p.request(n)).toMatchObject({
        requestId: requestId(n * 100),
        attempt: 1,
        operationId: batchId(n),
        txHash: batchHash(n),
      })
  })

  it("asks for the burns the allowance covers, and for the others once it covers them", async () => {
    const p = await page([1, 2, 3, 4].map((n) => requested(n)))
    for (const id of ["w1", "w3"]) p.sponsor.uncovered.add(id)
    await p.passes(3)
    expect(p.sponsor.sent).toEqual(["w2", "w4"])
    for (const n of [1, 3]) expect((await p.record(n)).relay).toEqual(requested(n).relay)

    p.sponsor.uncovered.clear()
    await p.passes(2)
    expect(p.sponsor.sent).toEqual(["w2", "w4", "w1", "w3"])
  })

  it("takes the burns in turn, so those the allowance never covers hold up no other", async () => {
    const all = Array.from({ length: 2 * OWED_BURNS_PER_PASS + 1 }, (_, i) => i + 1)
    const p = await page(all.map((n) => requested(n)))
    for (const n of all.slice(0, -1)) p.sponsor.uncovered.add(`w${n}`)
    await p.passes(2)
    expect(p.sponsor.sent).toEqual([])
    await p.pass()
    expect(p.sponsor.sent).toEqual([`w${all.length}`])
  })

  it("asks for the other burns while the sends of some fail", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const p = await page([1, 2, 3].map((n) => requested(n)))
    p.sponsor.whileProven = async (localId) => {
      if (localId !== "w3") throw new WalletError("unknown", "unproven")
    }
    await p.passes(3)
    expect(p.sponsor.sent).toEqual(["w3"])
  })

  it.each([
    ["on the same page", (p: Awaited<ReturnType<typeof page>>) => p],
    ["after a reload", () => page([])],
  ])(
    "asks for another burn before one whose later request expired unrun too, %s",
    async (_, next) => {
      const p = await page([requested(1), requested(2)])
      await p.passes(1)
      expect(p.sponsor.sent).toEqual(["w1"])

      world.clock = EXPIRED + 86_400_000
      await (await next(p)).passes(1)
      expect(await p.request(1)).toMatchObject({ attempt: 1 })
      expect(await p.request(2)).toMatchObject({ attempt: 1, txHash: batchHash(2) })
    },
  )

  it("fails the pass while the rail refuses the request, for the Runtime to retry on its backoff", async () => {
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

  it("looks at a fixed number of burns a pass, within a fixed number of reads", async () => {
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
    expect(p.sponsor.planned[0]).toHaveLength(OWED_BURNS_PER_PASS)
    expect(await p.request(3)).toMatchObject({ attempt: 1, txHash: batchHash(1) })
    // One read of the rails, one per portal the burns left, one per burn the pass looks at, and
    // one more per rebuilt burn among them.
    expect(p.reads.rails).toBe(1)
    expect([...p.reads.deployments].sort()).toEqual([PORTAL, OTHER_PORTAL, UNSERVED_PORTAL].sort())
    expect(p.reads.spent).toHaveLength(OWED_BURNS_PER_PASS)
    expect(p.reads.recovered).toEqual([txHash(6), txHash(7)])

    // Nothing is read while the batch may still land.
    const read = structuredClone(p.reads)
    await p.pass()
    expect(p.reads).toEqual(read)
    expect(p.sponsor.planned).toHaveLength(1)

    // The burns no pass has looked at go first.
    await p.settle(1, "included")
    await p.pass()
    expect(p.sponsor.planned[1]!.map(({ localId }) => localId)).toEqual(
      [8, 9, 4, 5, 6].map((n) => `w${n}`),
    )
    expect(await p.request(8)).toMatchObject({ attempt: 1, txHash: batchHash(2) })
    expect(p.reads.spent).toHaveLength(2 * OWED_BURNS_PER_PASS)
  })
})
