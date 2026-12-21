// @vitest-environment node
/**
 * `verifiedFill` fills the verified pool and sends each fresh address its first authorization, when
 * the Session opens, as soon as an `issue` settles, and once the user asks for another.
 */
import { describe, expect, it, vi } from "vitest"
import { loadRecords, memoryBackend, type SipaDeposits } from "@obsidion/front-core/headless"
import { verifiedDeadline } from "../../../src/verified/credential"
import {
  A_MONTH,
  chain,
  issue,
  LAST,
  LOG,
  newest,
  NEXT,
  NOW,
  openPage,
  OUTBOX,
  pooled,
  SIPA,
  stopPages,
} from "./verifiedHarness"

stopPages()

describe("verifiedFill", () => {
  it("makes a pooled address ready with no user action as soon as an issue settles", async () => {
    const world = chain()
    world.state.credential = null
    const page = openPage(await pooled(), world)
    await page.opened()
    await page.run()
    expect(world.sent).toEqual([])

    // The credential Query still holds the read from before: the issue alone runs the fill, which
    // reads the credential the issue wrote.
    world.state.credential = A_MONTH
    world.state.held = LOG
    await page.run()
    expect(world.sent).toEqual([])
    await issue(page.operations, world)
    await vi.waitFor(() => expect(world.sent).toEqual([{ step: "authorize" }]))

    await vi.waitFor(async () => {
      await page.run()
      expect(world.sent).toEqual([{ step: "authorize" }, { step: "log", notify: true }])
    })
    expect(await page.ready()).toEqual({
      kind: "ready",
      address: SIPA,
      deadline: verifiedDeadline(NOW),
    })

    world.state.held = OUTBOX
    await page.run()
    await page.run()
    expect(world.sent.slice(2)).toEqual([{ step: "outbox", notify: false }])
  })

  it("fills the pool and authorizes the address it derives when the Session opens, not on a hand-out", async () => {
    const backend = memoryBackend()
    const world = chain()
    world.state.held = LOG
    world.state.fills = [SIPA]
    const page = openPage(backend, world)
    await page.opened()
    await page.run()
    expect(world.sent).toEqual([{ step: "authorize" }, { step: "log", notify: true }])

    // A hand-out empties the pool, and nothing derives or authorizes until the next open or request.
    expect(await page.store.handOut([SIPA], NOW)).toMatchObject({ sipaAddress: SIPA })
    world.state.fills = [NEXT]
    await page.run()
    expect(world.sent).toHaveLength(2)
    expect((await loadRecords(page.store.view)).map((r) => r.sipaAddress)).toEqual([SIPA])

    const reopened = openPage(backend, world)
    await reopened.opened()
    await reopened.run()
    expect(world.sent.slice(2)).toEqual([{ step: "authorize" }, { step: "log", notify: true }])
  })

  it.each<[string, Parameters<SipaDeposits["apply"]>[1]]>([
    ["the scan sees funds at", { type: "observed", fields: { amountAtomic: "1" } }],
    ["this device's send confirms to", { type: "fundingSent", fields: { fundingTxHash: "0x01" } }],
  ])(
    "authorizes the next address only once the user asks, after %s the last",
    async (_, funding) => {
      const world = chain()
      world.state.held = LOG
      world.state.fills = [SIPA]
      const page = openPage(memoryBackend(), world)
      await page.opened()
      await page.run()
      // Handed out, paid and asked past in one ms: the request still counts from after the hand-out.
      expect(await page.store.handOut([SIPA], NOW)).toMatchObject({ sipaAddress: SIPA })
      world.state.fills = [NEXT, LAST]

      await page.store.apply(SIPA, funding)
      await page.run()
      expect(world.to).toEqual([SIPA, SIPA])
      expect(await page.ready()).toEqual({ kind: "unrequested" })

      page.request()
      expect(await page.ready()).toEqual({ kind: "authorizing" })
      await vi.waitFor(async () => {
        await page.run()
        expect(await page.ready()).toMatchObject({ kind: "ready", address: NEXT })
      })
      expect(world.to.slice(2)).toEqual([NEXT, NEXT])

      // Handing the new address out runs nothing.
      expect(await page.store.handOut([NEXT], world.state.now + 1)).toMatchObject({
        sipaAddress: NEXT,
      })
      await page.run()
      expect(world.to.slice(2)).toEqual([NEXT, NEXT])
    },
  )

  it.each(["derivation", "authorization"] as const)(
    "reads failed once a requested address's %s fails, and prepares it when the user asks again",
    async (step) => {
      const world = chain()
      world.state.held = LOG
      world.state.fills = [SIPA]
      const page = openPage(memoryBackend(), world)
      await page.opened()
      await page.run()
      await page.store.handOut([SIPA], NOW)
      page.hold(SIPA)
      world.state.fills = [NEXT]
      if (step === "derivation") world.state.down = "fill"
      else world.state.failOn = "authorize"

      page.request()
      await vi.waitFor(async () => expect(await page.ready()).toEqual({ kind: "failed" }))

      world.state.down = undefined
      page.request()
      await vi.waitFor(async () => {
        await page.run()
        expect(await page.ready()).toMatchObject({ kind: "ready", address: NEXT })
      })
    },
  )

  it("waits for a retried authorization while a chain read holds it up, and fails only once it does", async () => {
    const world = chain()
    world.state.held = LOG
    world.state.fills = [SIPA]
    const page = openPage(memoryBackend(), world)
    await page.opened()
    await page.run()
    await page.store.handOut([SIPA], NOW)
    page.hold(SIPA)
    world.state.fills = [NEXT]
    world.state.failOn = "authorize"
    const reads = world.state.reads
    let release!: () => void
    world.state.readable = new Promise((resolve) => (release = resolve))
    void page.run()
    await vi.waitFor(() => expect(world.state.reads).toBeGreaterThan(reads))
    page.request()
    await vi.waitFor(async () => expect(await page.ready()).toEqual({ kind: "failed" }))

    world.state.now += 60_000
    world.state.failOn = "authorize"
    page.request()
    await page.opened()
    // The fill is done, and the authorization it left to `verifiedAddresses` is not sent yet.
    expect(await page.ready()).toEqual({ kind: "authorizing" })

    world.state.now += 60_000
    release()
    await vi.waitFor(async () => expect(await page.ready()).toEqual({ kind: "failed" }))

    page.request()
    await vi.waitFor(async () => {
      await page.run()
      expect(await page.ready()).toMatchObject({ kind: "ready", address: NEXT })
    })
  })

  it.each(["credential", "fill"] as const)(
    "fills and authorizes on the retry of an open whose %s read failed",
    async (down) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      const backend = memoryBackend()
      const world = chain()
      world.state.fills = [SIPA]
      world.state.down = down
      const page = openPage(backend, world)
      await page.opened()
      expect(await loadRecords(page.store.view)).toEqual([])

      world.state.down = undefined
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.waitFor(() => expect(world.sent).toEqual([{ step: "authorize" }]))
      expect((await loadRecords(page.store.view)).map((r) => r.sipaAddress)).toEqual([SIPA])
    },
  )

  it("authorizes until the deadline of the day its send gets the proving slot", async () => {
    const midnight = Date.UTC(2026, 11, 4)
    const world = chain()
    world.state.now = midnight - 1_000
    world.state.fills = [SIPA]
    world.state.slotWait = 2_000
    const page = openPage(memoryBackend(), world)

    await page.opened()

    expect(await newest(page.store)).toMatchObject([{ deadline: verifiedDeadline(midnight) }])
  })
})
