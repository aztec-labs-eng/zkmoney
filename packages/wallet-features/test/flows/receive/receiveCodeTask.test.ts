/**
 * Receive's code Task: it opens each visit on a plain code, replaces a code only while it waits for
 * an address or is stale, keeps the next code while the receipt shows, and takes turns with the
 * screen's writes.
 */
import { expect, it, vi } from "vitest"
import { periodicSteps, table } from "../../../../front-core/test/engine/taskTable"
import { setCodeAmount } from "../../../src/receive/receiveCode"
import { addr } from "../../receive/codeHarness"
import { NOW, at, receiveClock, receiveWork } from "./receiveWork"

receiveClock()

const receive = (ready: Parameters<typeof receiveWork>[0], requester?: string) => {
  const r = receiveWork(ready, { requester })
  return { ...r, wake: () => r.wake(r.work.task) }
}

/** A screen that stays: its writes are never let go. */
const stays = new AbortController().signal

it("looks for an address every 10 s while Receive shows a code without one, paused while hidden, at once on show and restart", async () => {
  const r = receiveWork([], { built: false, started: false })
  let reads = 0
  const readyAddress = r.deps.readyAddress
  r.deps.readyAddress = () => {
    reads++
    return readyAddress()
  }
  r.show()
  await table(periodicSteps(r.runs, r.build, 10_000), () => reads)
})

it("opens each visit on a plain code once Receive shows, keeping its address", async () => {
  const r = receive([at(1)])
  await setCodeAmount(r.deps, { amountInput: "5", noteInput: "lunch" }, NOW)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(r.minted).toHaveLength(1)
  r.show()
  await vi.advanceTimersByTimeAsync(0)
  expect(r.code()).toMatchObject({ amountAtomic: "0", note: undefined, address: addr(1) })
  await vi.advanceTimersByTimeAsync(30_000)
  expect(r.minted).toHaveLength(2)
})

it("retries a failed mint after 10 s, and replaces an address-less code once an address is ready", async () => {
  const r = receive([null, null, at(2)])
  const mint = r.deps.mint
  r.deps.mint = () => {
    r.deps.mint = mint
    return Promise.reject(new Error("node down"))
  }
  r.show()
  const steps: Array<[string, number, string | undefined | null]> = [
    ["the first mint fails", 0, null],
    ["the retry mints a code with no address", 10_000, undefined],
    ["the next pass takes the ready address", 10_000, addr(2)],
    ["a code with its address stays", 30_000, addr(2)],
  ]
  for (const [label, ms, address] of steps) {
    await vi.advanceTimersByTimeAsync(ms)
    expect(r.code() ? r.code()?.address : null, label).toBe(address)
  }
  expect(r.minted).toHaveLength(2)
})

it("mints the next code at once after a payment, and keeps it while the receipt shows", async () => {
  const r = receive([at(3), null, at(4)])
  r.show()
  await vi.advanceTimersByTimeAsync(0)
  const paid = r.code()!
  r.paidIds.add(paid.requestId)
  r.visits.apply({ type: "paid", visit: r.visits.visit.get().id, requestId: paid.requestId })
  await r.wake()
  const next = r.code()
  expect(next).toMatchObject({ amountAtomic: "0", address: undefined })
  expect(next?.requestId).not.toBe(paid.requestId)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(r.code()).toBe(next)
  r.visits.apply({ type: "receiptSeen", visit: r.visits.visit.get().id })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(r.code()?.address).toBe(addr(4))
})

it("replaces a code pinned to the account a move leaves at once, keeping its amount", async () => {
  const r = receive([at(5), at(6)], "0xold")
  r.show()
  await vi.advanceTimersByTimeAsync(0)
  await r.work.write(
    r.deps,
    (deps, now) => setCodeAmount(deps, { amountInput: "5", noteInput: "" }, now),
    stays,
  )
  r.deps.requester = "0xnew"
  await r.wake()
  expect(r.code()).toMatchObject({
    amountAtomic: "5000000000000000000",
    requester: "0xnew",
    address: addr(6),
  })
})

it("takes turns with the screen's writes, so two mints never run at once", async () => {
  const r = receive([null, null, at(7)])
  const mint = r.deps.mint
  let running = 0
  let most = 0
  let open = () => {}
  const gate = new Promise<void>((resolve) => (open = resolve))
  r.deps.mint = async (args) => {
    most = Math.max(most, ++running)
    if (r.minted.length === 1) await gate
    return mint(args).finally(() => running--)
  }
  r.show()
  await vi.advanceTimersByTimeAsync(0)
  const priced = r.work.write(
    r.deps,
    (deps, now) => setCodeAmount(deps, { amountInput: "5", noteInput: "" }, now),
    stays,
  )
  await vi.advanceTimersByTimeAsync(10_000)
  open()
  await priced
  await vi.advanceTimersByTimeAsync(0)
  expect(most).toBe(1)
  expect(r.code()).toMatchObject({ amountAtomic: "5000000000000000000", address: addr(7) })
})

it("never starts a pass still waiting for its turn when Receive goes, and finishes the write that started", async () => {
  const r = receive([null, null, at(9)])
  const leave = r.show()
  await vi.advanceTimersByTimeAsync(0)
  expect(r.minted).toHaveLength(1)
  const mint = r.deps.mint
  let open = () => {}
  const gate = new Promise<void>((resolve) => (open = resolve))
  r.deps.mint = async (args) => {
    await gate
    return mint(args)
  }
  const priced = r.work.write(
    r.deps,
    (deps, now) => setCodeAmount(deps, { amountInput: "5", noteInput: "" }, now),
    stays,
  )
  await vi.advanceTimersByTimeAsync(10_000)
  leave()
  open()
  await expect(priced).resolves.toMatchObject({ amountAtomic: "5000000000000000000" })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(r.minted.map((m) => m.amountInput)).toEqual(["", "5"])
})
