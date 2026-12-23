// @vitest-environment node
/**
 * `verifiedAddresses` walks each verified address on from its first authorization: a broadcast per
 * witness, and a new authorization once the last expired or failed, ahead of the deadline, or for a
 * balance no authorization admits.
 */
import { describe, expect, it, vi } from "vitest"
import { loadRecords } from "@obsidion/front-core/headless"
import type { HeldCredential } from "@obsidion/sdk"
import { verifiedDeadline } from "../../../src/verified/credential"
import {
  chain,
  DAY_MS,
  derive,
  dropped,
  funded,
  included,
  issue,
  LAST,
  LIMIT,
  LOG,
  newest,
  NEXT,
  NOW,
  openPage,
  OUTBOX,
  pooled,
  REPLACED_FACTORY,
  SIPA,
  stopPages,
  swept,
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

  it.each([
    ["its Outbox broadcast", OUTBOX, ["deposit"], ["authorize", "outbox", "outbox"]],
    [
      "its authorization and log broadcast",
      LOG,
      ["authorize", "deposit"],
      ["authorize", "log", "authorize", "log"],
    ],
  ])("sends %s again once a reorg drops what had settled", async (_, held, flows, steps) => {
    const world = chain()
    world.state.held = held
    const page = openPage(await pooled(), world)
    await page.opened()
    await page.run()
    // The reorg layer reopens each Operation, and the chain then reads its tx dropped.
    for (const { operationId, flow } of await loadRecords(page.operations.view))
      if (flows.includes(flow)) await page.operations.apply(operationId, { type: "demoted" })
    await page.operations.resolveSent(dropped)

    await page.run()

    expect(world.sent.map((s) => s.step)).toEqual(steps)
  })

  it("reads a witness for a first broadcast ahead of two that wait for the Outbox", async () => {
    const world = chain()
    const page = openPage(await pooled(SIPA, NEXT, LAST), world)
    await page.opened()
    await page.run()
    world.state.held = LOG
    for (let run = 0; run < 3; run++) await page.run()

    expect((await newest(page.store)).map((a) => a?.log?.landed)).toEqual([true, true, true])

    // A sweep puts the last one back ahead of the two still waiting.
    await swept(page.store, LAST, "7")
    await page.run()
    expect(world.to.slice(6)).toEqual([LAST])
  })

  it("reads a held Outbox witness in its first run beside two addresses whose log witness never comes", async () => {
    const world = chain()
    world.state.held = LOG
    const page = openPage(await pooled(LAST), world)
    await page.opened()
    await page.run()
    world.state.held = { kind: "none" }
    await derive(page.store, SIPA)
    await derive(page.store, NEXT)
    await issue(page.operations, world)
    await vi.waitFor(() => expect(world.sent).toHaveLength(4))
    const last = (await loadRecords(page.store.view)).find((r) => r.sipaAddress === LAST)
    world.state.heldBy[last!.verified!.authorizations[0]!.operationId] = OUTBOX

    await page.run()

    expect(world.sent.slice(4)).toEqual([{ step: "outbox", notify: false }])
  })

  it("reads a held log witness in its first run behind idle addresses and two held Outbox ones", async () => {
    const world = chain()
    world.state.held = LOG
    const page = openPage(await pooled(NEXT, LAST), world)
    await page.opened()
    await page.run()
    world.state.held = OUTBOX
    await derive(page.store, SIPA)
    await issue(page.operations, world)
    await vi.waitFor(() => expect(world.sent).toHaveLength(5))
    const sipa = (await loadRecords(page.store.view)).find((r) => r.sipaAddress === SIPA)
    world.state.heldBy[sipa!.verified!.authorizations[0]!.operationId] = LOG
    // Pooled addresses never authorized: nothing to send, and no witness to read.
    for (let i = 0; i < 20; i++)
      await derive(page.store, `0x${(0xd00 + i).toString(16).padStart(40, "0")}`)

    await page.run()

    expect(world.sent.slice(5)).toContainEqual({ step: "log", notify: true })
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

  it("authorizes a pooled address again under 2 days from its deadline, sending nothing twice across a reload", async () => {
    const backend = await pooled()
    const world = chain()
    world.state.held = OUTBOX
    const first = openPage(backend, world)
    await first.opened()
    await first.run()
    expect(world.sent).toEqual([{ step: "authorize" }, { step: "outbox", notify: true }])

    world.state.now = verifiedDeadline(NOW) * 1000 - DAY_MS
    world.state.hangOn = "authorize"
    void first.run()
    await world.state.hung
    first.runtime.stop()
    world.state.hangOn = undefined
    const second = openPage(backend, world)
    await second.opened()
    await second.run()
    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "outbox", "authorize"])

    await second.operations.resolveSent(included)
    await second.run()
    await second.run()

    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "outbox", "authorize", "outbox"])
    const [record] = await loadRecords(second.store.view)
    expect(record?.verified?.authorizations).toMatchObject([
      { deadline: verifiedDeadline(NOW), outbox: { landed: true } },
      { deadline: verifiedDeadline(world.state.now), authorized: true, outbox: { landed: true } },
    ])
  })

  it("keeps only the newest address handed out ahead of its deadline, leaving an older one with no balance to lapse", async () => {
    const backend = await pooled()
    const world = chain()
    world.state.held = OUTBOX
    const page = openPage(backend, world)
    await page.opened()
    await page.run()
    await page.store.apply(SIPA, { type: "shown", at: NOW })
    await derive(page.store, NEXT, 2)
    await issue(page.operations, world)
    await vi.waitFor(() => expect(world.to).toEqual([SIPA, SIPA, NEXT]))
    await page.run()
    await page.store.apply(NEXT, { type: "shown", at: NOW + 1 })
    expect(world.to).toEqual([SIPA, SIPA, NEXT, NEXT])

    world.state.now = verifiedDeadline(NOW) * 1000 - DAY_MS
    await page.run()

    expect(world.sent.slice(4).map((s) => s.step)).toEqual(["authorize", "outbox"])
    expect(world.to.slice(4)).toEqual([NEXT, NEXT])
  })

  it.each<[string, Parameters<typeof funded>[1], string[], string?]>([
    ["restored from the chain", undefined, ["authorize", "log"]],
    [
      "whose authorization expired",
      { at: NOW - 10 * DAY_MS, maxAmount: LIMIT },
      ["authorize", "log"],
    ],
    [
      "authorized a day ago for less than it holds",
      { at: NOW - DAY_MS, maxAmount: 100n },
      ["authorize", "log"],
    ],
    // An authorization under the deadline its newest already has would admit no more.
    ["authorized today for less than it holds", { at: NOW - 60_000, maxAmount: 100n }, ["log"]],
    [
      "swept once and paid again after its authorization expired",
      { at: NOW - 10 * DAY_MS, maxAmount: LIMIT },
      ["authorize", "log"],
      "7",
    ],
  ])(
    "takes the due steps of a funded address outside the pool %s",
    async (_, authorization, steps, claimed) => {
      const world = chain()
      world.state.held = LOG
      const page = openPage(await funded(500n, authorization, undefined, claimed), world)

      await page.run()

      expect(world.sent.map((s) => s.step)).toEqual(steps)
      expect(world.to).toEqual(steps.map(() => SIPA))
      expect(await page.ready()).toEqual({ kind: "unrequested" })
    },
  )

  it("authorizes and sweeps a funded address of a replaced factory on that factory", async () => {
    const world = chain()
    world.state.held = LOG
    const page = openPage(await funded(500n, undefined, REPLACED_FACTORY), world)

    await page.opened()
    await page.run()

    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "log"])
    expect(world.to).toEqual([SIPA, SIPA])
    expect(world.factories).toEqual([REPLACED_FACTORY, REPLACED_FACTORY])
  })

  it("authorizes no funded address that another factory derived on the same table", async () => {
    const world = chain()
    world.state.held = LOG
    const page = openPage(
      await funded(500n, undefined, "0x00000000000000000000000000000000000000f6"),
      world,
    )

    await page.opened()
    await page.run()

    expect(world.sent).toEqual([])
  })

  it("authorizes nothing ahead of a deadline or for a balance while no credential covers the new deadline, yet broadcasts under the live one", async () => {
    const backend = await pooled()
    const world = chain()
    world.state.held = LOG
    const first = openPage(backend, world)
    await first.opened()
    await first.run()
    const later = verifiedDeadline(NOW) * 1000 - DAY_MS
    world.state.credential = { validUntil: verifiedDeadline(later) - 1 }
    world.state.now = later
    world.state.held = OUTBOX
    const restored = openPage(await funded(500n), world)
    const reopened = openPage(backend, world)

    await reopened.opened()
    await reopened.run()
    await restored.opened()
    await restored.run()

    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "log", "outbox"])
  })

  it("broadcasts again after each sweep, with the Outbox witness once it holds and the log one before", async () => {
    const world = chain()
    world.state.held = LOG
    const page = openPage(await pooled(), world)
    await page.opened()
    await page.run()
    await swept(page.store, SIPA, "7")
    await page.run()
    await page.run()
    world.state.held = OUTBOX
    await page.run()
    await swept(page.store, SIPA, "9")
    await page.run()
    await page.run()

    expect(world.sent).toEqual([
      { step: "authorize" },
      { step: "log", notify: true },
      { step: "log", notify: false },
      { step: "outbox", notify: false },
      { step: "outbox", notify: false },
    ])
  })

  it("sends no broadcast again while one is pending, nor twice across a reload", async () => {
    const backend = await pooled()
    const world = chain()
    world.state.held = OUTBOX
    const first = openPage(backend, world)
    await first.opened()
    await first.run()
    await swept(first.store, SIPA, "7")
    world.state.hangOn = "outbox"
    void first.run()
    await world.state.hung
    first.runtime.stop()
    world.state.hangOn = undefined

    const second = openPage(backend, world)
    await second.opened()
    await second.run()
    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "outbox", "outbox"])
    await second.operations.resolveSent(included)
    await second.run()
    await second.run()

    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "outbox", "outbox"])
    expect(await second.ready()).toMatchObject({ kind: "ready" })
  })

  it("sends no broadcast again after the deadline", async () => {
    const backend = await pooled()
    const world = chain()
    world.state.held = OUTBOX
    const first = openPage(backend, world)
    await first.opened()
    await first.run()
    await swept(first.store, SIPA, "7")
    first.runtime.stop()
    world.state.credential = null
    world.state.now = verifiedDeadline(NOW) * 1000

    const later = openPage(backend, world)
    await later.opened()
    await later.run()

    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "outbox"])
  })

  it("broadcasts under the live authorization once its renewal failed and no credential covers another", async () => {
    const backend = await pooled()
    const world = chain()
    const first = openPage(backend, world)
    await first.opened()
    await first.run()
    world.state.now = verifiedDeadline(NOW) * 1000 - DAY_MS
    world.state.failOn = "authorize"
    await first.run()
    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "authorize"])
    first.runtime.stop()

    world.state.credential = { validUntil: verifiedDeadline(world.state.now) - 1 }
    world.state.held = LOG
    const second = openPage(backend, world)
    await second.opened()
    await second.run()

    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "authorize", "log"])
    expect(await second.ready()).toEqual({
      kind: "ready",
      address: SIPA,
      deadline: verifiedDeadline(NOW),
    })
  })

  it("broadcasts while the credential cannot be read, and authorizes on its cadence once it can", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const world = chain()
    world.state.held = LOG
    const page = openPage(await pooled(), world)
    await page.opened()
    await page.run()
    // A second address whose authorization the chain turns down.
    await derive(page.store, NEXT)
    world.state.failOn = "authorize"
    await issue(page.operations, world)
    await vi.waitFor(() => expect(world.sent).toHaveLength(3))

    // The next issue reads the credential again, and that read fails.
    world.state.down = "credential"
    world.state.held = OUTBOX
    await issue(page.operations, world)
    await page.run()
    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "log", "authorize", "outbox"])
    await vi.advanceTimersByTimeAsync(30_000)

    world.state.down = undefined
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() =>
      expect(world.sent.map((s) => s.step).slice(4)).toEqual(["authorize", "outbox"]),
    )
  })
})
