// @vitest-environment node
/**
 * `verifiedAddresses` walks each pooled verified address on from its first authorization: a
 * broadcast per witness, and a new authorization once the last expired or failed.
 */
import { describe, expect, it, vi } from "vitest"
import { loadRecords } from "@obsidion/front-core/headless"
import type { HeldCredential } from "@obsidion/sdk"
import { verifiedDeadline } from "../../../src/verified/credential"
import {
  chain,
  derive,
  included,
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

describe("verifiedAddresses", () => {
  it.each([
    ["expired", ["authorize", "outbox", "authorize", "outbox"]],
    ["failed", ["authorize", "authorize", "outbox"]],
  ])(
    "authorizes again on its cadence an address whose only authorization %s",
    async (how, steps) => {
      const world = chain()
      world.state.held = OUTBOX
      if (how === "failed") world.state.failOn = "authorize"
      const page = openPage(await pooled(), world)
      await page.opened()
      if (how === "expired") {
        await page.run()
        world.state.now = verifiedDeadline(NOW) * 1000
      }

      await page.run()

      expect(world.sent.map((s) => s.step)).toEqual(steps)
      expect(await newest(page.store)).toMatchObject([
        { deadline: verifiedDeadline(world.state.now), authorized: true },
      ])
    },
  )

  it("reads a witness for a first broadcast ahead of two that wait for the Outbox", async () => {
    const world = chain()
    const page = openPage(await pooled(SIPA, NEXT, LAST), world)
    await page.opened()
    await page.run()
    world.state.held = LOG
    for (let run = 0; run < 3; run++) await page.run()

    expect((await newest(page.store)).map((a) => a?.log?.landed)).toEqual([true, true, true])
  })

  it("reads each waiting address in turn, so one whose Outbox witness never comes holds none back", async () => {
    const world = chain()
    world.state.held = LOG
    const page = openPage(await pooled(SIPA, NEXT, LAST), world)
    await page.opened()
    for (let run = 0; run < 3; run++) await page.run()
    const [, , last] = await newest(page.store)
    world.state.heldBy[last!.operationId] = OUTBOX

    for (let run = 0; run < 3; run++) {
      world.state.now += 30_000
      await page.run()
    }

    expect((await newest(page.store)).map((a) => !!a?.outbox?.landed)).toEqual([false, false, true])
  })

  it.each(["authorize", "log", "outbox"])(
    "resumes after a reload that cut the %s step off, and sends no step twice",
    async (cut) => {
      const backend = await pooled()
      const world = chain()
      world.state.hangOn = cut
      world.state.held = LOG
      const first = openPage(backend, world)
      if (cut !== "authorize") await first.opened()
      if (cut === "outbox") {
        await first.run()
        world.state.held = OUTBOX
      }
      void first.run()
      await world.state.hung
      first.runtime.stop()

      const second = openPage(backend, world)
      world.state.hangOn = undefined
      const reads = world.state.reads
      await second.opened()
      await second.run()
      // Its tx is still pending: the record waits for the chain, and reads no witness meanwhile.
      const steps = ["authorize", "log", "outbox"]
      expect(world.sent.map((s) => s.step)).toEqual(steps.slice(0, steps.indexOf(cut) + 1))
      expect(world.state.reads).toBe(reads)

      await second.operations.resolveSent(included)
      await second.run()
      world.state.held = OUTBOX
      await second.run()

      expect(world.sent.map((s) => s.step)).toEqual(steps)
      const [record] = await loadRecords(second.store.view)
      expect(record?.verified?.authorizations).toMatchObject([
        { authorized: true, log: { landed: true }, outbox: { landed: true } },
      ])
    },
  )

  it.each<[string, HeldCredential | null]>([
    ["no credential", null],
    ["a credential that ends before the deadline", { validUntil: verifiedDeadline(NOW) - 1 }],
  ])("sends nothing with %s", async (_, credential) => {
    const world = chain()
    world.state.credential = credential
    world.state.held = LOG
    const page = openPage(await pooled(), world)

    await page.opened()
    await page.run()

    expect(world.sent).toEqual([])
    expect(await page.ready()).toEqual({ kind: "none" })
  })

  it("broadcasts under a live authorization while the credential cannot be read, then retries", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const backend = await pooled()
    const world = chain()
    world.state.held = LOG
    const first = openPage(backend, world)
    await first.opened()
    await first.run()
    // A second address whose authorization the chain turns down.
    await derive(first.store, NEXT)
    world.state.failOn = "authorize"
    await issue(first.operations, world)
    await vi.waitFor(() => expect(world.sent).toHaveLength(3))
    first.runtime.stop()

    // The fill waits out the backoff its turned-down send left, so the steps read the credential.
    world.state.down = "credential"
    world.state.held = OUTBOX
    const second = openPage(backend, world)
    await second.run()
    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "log", "authorize", "outbox"])

    world.state.down = undefined
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() =>
      expect(world.sent.map((s) => s.step).slice(4)).toEqual(["authorize", "outbox"]),
    )
  })
})
