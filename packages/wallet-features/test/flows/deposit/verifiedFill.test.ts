// @vitest-environment node
/**
 * `verifiedFill` fills the verified pool and sends each fresh address its first authorization, when
 * the Session opens, as soon as an `issue` settles, and once the address last handed out is paid.
 */
import { describe, expect, it, vi } from "vitest"
import { loadRecords, memoryBackend } from "@obsidion/front-core/headless"
import { verifiedDeadline } from "../../../src/verified/credential"
import {
  A_MONTH,
  chain,
  issue,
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

    // A hand-out empties the pool, and nothing derives or authorizes until the next open or payment.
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

  it.each(["the scan sees", "this device sends"] as const)(
    "fills again once %s a payment to the address handed out",
    async (payment) => {
      const world = chain()
      world.state.held = LOG
      world.state.fills = [SIPA]
      const page = openPage(memoryBackend(), world)
      await page.opened()
      await page.run()
      expect(await page.store.handOut([SIPA], NOW)).toMatchObject({ sipaAddress: SIPA })
      world.state.fills = [NEXT]
      world.state.now += 120_000

      if (payment === "this device sends") page.pay(SIPA)
      else
        await page.store.apply(SIPA, {
          type: "observed",
          fields: { phase: "sweeping", amount: "1", tokenDecimals: 18, fee: "0" },
        })

      // The deposit screen waits for the next verified address instead of handing out a plain one.
      expect((await page.ready()).kind).not.toBe("none")
      await vi.waitFor(async () => {
        await page.run()
        expect(await page.ready()).toMatchObject({ kind: "ready", address: NEXT })
      })
      expect(world.to.slice(2)).toEqual([NEXT, NEXT])
    },
  )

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
