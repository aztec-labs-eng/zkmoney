// @vitest-environment node
/**
 * What the deposit screen reads of the verified rail while the Tasks prepare an address: it waits
 * while an address may still become ready, and stops waiting once none can.
 */
import { describe, expect, it, vi } from "vitest"
import { memoryBackend } from "@obsidion/front-core/headless"
import type { HeldCredential } from "@obsidion/sdk"
import { verifiedDeadline } from "../../../src/verified/credential"
import {
  A_MONTH,
  chain,
  DAY_MS,
  issue,
  LOG,
  newest,
  NEXT,
  NOW,
  openPage,
  pooled,
  pooledOnReplaced,
  SIPA,
  stopPages,
} from "./verifiedHarness"

stopPages()

/** Holds each fill that derives an address until the returned release. */
function holdFill(world: ReturnType<typeof chain>): () => void {
  let release!: () => void
  world.state.afterDerive = new Promise((resolve) => (release = resolve))
  return release
}

/** Valid on the day of `at`, ms, and up for renewal from the next UTC midnight. */
const endsAfterNextDeadline = (at: number): HeldCredential => ({
  validUntil: verifiedDeadline(at) + 3_600,
})

describe("selectVerifiedReady", () => {
  it.each<[string, HeldCredential | null]>([
    ["the Session opens", A_MONTH],
    ["an issue settles", null],
  ])(
    "reads authorizing from when %s, through the fill's derivation, until its address is ready",
    async (_, atOpen) => {
      const world = chain()
      world.state.credential = atOpen
      world.state.fills = [SIPA]
      world.state.held = LOG
      const release = holdFill(world)
      const page = openPage(memoryBackend(), world)
      if (!atOpen) {
        await page.opened()
        expect(await page.ready()).toEqual({ kind: "none" })
        world.state.credential = A_MONTH
        await issue(page.operations, world)
      }
      expect(await page.ready()).toEqual({ kind: "authorizing" })

      await vi.waitFor(async () => expect(await newest(page.store)).toEqual([undefined]))
      expect(await page.ready()).toEqual({ kind: "authorizing" })

      release()
      await page.opened()
      await vi.waitFor(async () => {
        await page.run()
        expect(await page.ready()).toMatchObject({ kind: "ready", address: SIPA })
      })
    },
  )

  it("stays authorizing across a UTC midnight that turns the credential renew mid-fill", async () => {
    const midnight = Date.UTC(2026, 11, 4)
    const world = chain()
    world.state.now = midnight - 60_000
    world.state.credential = endsAfterNextDeadline(world.state.now)
    world.state.fills = [SIPA]
    world.state.held = LOG
    const release = holdFill(world)
    const page = openPage(memoryBackend(), world)
    await vi.waitFor(async () => expect(await newest(page.store)).toEqual([undefined]))

    world.state.now = midnight + 60_000
    expect(await page.ready()).toEqual({ kind: "authorizing" })
    release()
    await page.opened()
    expect(await page.ready()).toEqual({ kind: "authorizing" })

    await vi.waitFor(async () => {
      await page.run()
      expect(await page.ready()).toMatchObject({ kind: "ready", address: SIPA })
    })
  })

  it.each([
    ["valid", 0, "authorizing"],
    ["renew", DAY_MS, "none"],
  ])(
    "reads a pooled address whose authorization failed after its hash was saved, under a %s credential (%i ms on), as %s",
    async (_, later, kind) => {
      const world = chain()
      world.state.credential = endsAfterNextDeadline(NOW)
      world.state.failOn = "authorize"
      const page = openPage(await pooled(), world)
      await page.opened()
      expect(await newest(page.store)).toMatchObject([{ deadline: verifiedDeadline(NOW) }])
      expect(page.operations.view.get().records).toMatchObject([{ state: "failed" }])

      world.state.now += later
      // The fill's retry finds no fresh address, or no credential that covers one.
      await page.opened()

      expect(await page.ready()).toEqual({ kind })
    },
  )

  it("reads a failed authorization's address as ready again once a retry authorizes it", async () => {
    const world = chain()
    world.state.failOn = "authorize"
    world.state.held = LOG
    const page = openPage(await pooled(), world)
    await page.opened()
    expect(await page.ready()).toEqual({ kind: "authorizing" })

    await vi.waitFor(async () => {
      await page.run()
      expect(await page.ready()).toMatchObject({ kind: "ready", address: SIPA })
    })
  })

  it("shows an address of the current factory, not one the replaced factory left in the pool", async () => {
    const world = chain()
    world.state.fills = [NEXT]
    world.state.held = LOG
    const page = openPage(await pooledOnReplaced(), world)
    await page.opened()

    await vi.waitFor(async () => {
      await page.run()
      expect(await page.ready()).toMatchObject({ kind: "ready", address: NEXT })
    })
    expect(world.to).not.toContain(SIPA)
  })

  it("stays authorizing once the fill throws, until its retry prepares the address", async () => {
    const world = chain()
    world.state.fills = [SIPA]
    world.state.held = LOG
    world.state.down = "fill"
    const release = holdFill(world)
    const page = openPage(memoryBackend(), world)
    await page.opened()
    expect(await page.ready()).toEqual({ kind: "authorizing" })

    world.state.down = undefined
    void page.opened()
    release()
    await vi.waitFor(async () => {
      await page.run()
      expect(await page.ready()).toMatchObject({ kind: "ready", address: SIPA })
    })
  })

  it("reads authorizing once the fill is done while its settled authorization waits to be reconciled", async () => {
    const world = chain()
    const page = openPage(await pooled(), world)
    await page.opened()
    expect(page.operations.view.get().records).toMatchObject([{ state: "settled" }])
    expect(await newest(page.store)).toEqual([expect.not.objectContaining({ authorized: true })])

    expect(await page.ready()).toEqual({ kind: "authorizing" })
    await page.run()
    expect(await page.ready()).toEqual({ kind: "publishing" })
  })

  it("waits for a request once the fill is done and its pool ages out", async () => {
    const world = chain()
    const page = openPage(await pooled(), world)
    await page.opened()
    await page.run()
    expect(await page.ready()).toEqual({ kind: "publishing" })

    world.state.now = NOW + 15 * DAY_MS

    expect(await page.ready()).toEqual({ kind: "unrequested" })
  })
})
