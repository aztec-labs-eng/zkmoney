// @vitest-environment node
/**
 * Home's own claim of a ticket signup's link as a session task: the gate it decides on, its
 * lifecycle, and how each end of a claim leaves the page's claims.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { startRuntime, TxInFlightError } from "@obsidion/front-core"
import { createClaims } from "../../../../src/features/paylink/claims"
import {
  ticketClaim,
  ticketClaimGate,
  type TicketClaimDeps,
} from "../../../../src/features/paylink/ticketClaim"
import type { PaymentLink } from "../../../../src/features/paylink/types"
import { TimeoutError } from "../../../../src/lib/withTimeout"
import { later, sessions, table } from "../../../../../front-core/test/engine/taskTable"

const FRAGMENT = "frag"
const OPENS = 1_000
const link = (over: Partial<PaymentLink> = {}): PaymentLink => ({
  url: "u",
  fragment: FRAGMENT,
  status: "unclaimed",
  flavor: "direct",
  claimableFrom: OPENS,
  ...over,
})
const OPEN_AT = OPENS + 30

describe("the automatic claim's gate", () => {
  const ready = { activation: "ready" as const, link: link(), chainNow: OPEN_AT, open: true }
  it.each([
    ["a signup not ready for its burn", { activation: "renew" as const }, { kind: "idle" }],
    ["no signup", { activation: undefined }, { kind: "idle" }],
    ["a link that does not decode", { link: null }, { kind: "idle" }],
    ["an email link", { link: link({ flavor: "email" }) }, { kind: "tap" }],
    ["a claimed link", { link: link({ status: "claimed" }) }, { kind: "tap" }],
    ["an expired window", { link: link({ claimableUntil: OPEN_AT - 1 }) }, { kind: "tap" }],
    [
      "an unread window",
      { link: link({ claimableFrom: undefined }) },
      { kind: "hold", hold: "preparing" },
    ],
    ["unread chain time", { chainNow: undefined }, { kind: "hold", hold: "preparing" }],
    [
      "a window still to open",
      { chainNow: OPEN_AT - 1 },
      { kind: "hold", hold: { claimableFrom: OPENS } },
    ],
    ["an upgrade or a move holding claims", { open: false }, { kind: "hold", hold: "preparing" }],
    ["an open window", {}, { kind: "claim" }],
  ])("%s", (_, over, gate) => {
    expect(ticketClaimGate({ ...ready, ...over })).toEqual(gate)
  })
})

const ends: (() => void)[] = []
beforeEach(() => {
  for (const level of ["warn", "error", "info"] as const)
    vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => {
  for (const end of ends.splice(0)) end()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function harness(over: Partial<TicketClaimDeps> = {}) {
  const claims = createClaims()
  const calls = { passes: 0, claims: 0, shown: [] as string[] }
  let answer: () => Promise<unknown> = async () => "0xclaim"
  const deps: TicketClaimDeps = {
    claims,
    stashed: () => (calls.passes++, FRAGMENT),
    loaded: async () => undefined,
    activation: () => "ready",
    link: () => link(),
    chainSeconds: async () => OPEN_AT,
    open: async () => true,
    claim: () => (calls.claims++, answer()),
    showFailure: (_, reason) => void calls.shown.push(reason),
    ...over,
  }
  const needs = {
    wallet: later<never>("wallet"),
    account: later<never>("account"),
    token: later<never>("token"),
    teeSigner: later<never>("teeSigner"),
    contractService: later<never>("contractService"),
  }
  const h = sessions(startRuntime)
  ends.push(h.end)
  h.tasks.push(
    ticketClaim(
      {
        wallet: needs.wallet.resource,
        account: needs.account.resource,
        token: needs.token.resource,
        teeSigner: needs.teeSigner.resource,
        contractService: needs.contractService.resource,
      },
      deps,
    ),
  )
  const account = { getAddress: () => ({ toString: () => "0xacc" }) }
  const ready = () => {
    needs.account.ready(account as never)
    for (const name of ["wallet", "token", "teeSigner", "contractService"] as const)
      needs[name].ready({ node: {} } as never)
  }
  const fail = (e: unknown) => (answer = () => Promise.reject(e))
  return { ...h, claims, calls, ready, fail, lose: () => needs.wallet.lose() }
}

it("passes every five seconds once its needs are ready, hidden too, and stops with the session", async () => {
  vi.useFakeTimers()
  const h = harness({ activation: () => undefined })
  await table(
    [
      ["start, a need pending", h.start, 5_000, 0],
      ["the need is ready", h.ready, 0, 1],
      ["visible", () => {}, 5_000, 2],
      ["hidden", h.hide, 10_000, 4],
      ["stop", h.stop, 20_000, 4],
      ["restart", h.start, 0, 5],
    ],
    () => h.calls.passes,
  )
})

it("holds while the window is shut, then claims once it opens and the link stays running till it ends", async () => {
  vi.useFakeTimers()
  let chainNow = OPENS
  const h = harness({ chainSeconds: async () => chainNow })
  h.start()
  h.ready()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.claims.state.get().holds.get(FRAGMENT)).toEqual({ claimableFrom: OPENS })
  expect(h.calls.claims).toBe(0)
  chainNow = OPEN_AT
  await vi.advanceTimersByTimeAsync(5_000)
  const state = h.claims.state.get()
  expect(h.calls.claims).toBe(1)
  expect(state.holds.has(FRAGMENT)).toBe(false)
  expect(state.autoTried.has(FRAGMENT)).toBe(true)
  expect(state.running.has(FRAGMENT)).toBe(false)
})

it("leaves a link another surface is claiming", async () => {
  vi.useFakeTimers()
  const h = harness()
  h.claims.start(FRAGMENT)
  h.start()
  h.ready()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(h.calls.claims).toBe(0)
})

it("starts no claim of a link another surface started while the pass waited", async () => {
  vi.useFakeTimers()
  const h = harness({
    open: async () => {
      h.claims.start(FRAGMENT)
      return true
    },
  })
  h.start()
  h.ready()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.calls.claims).toBe(0)
})

it("starts no claim once its run is let go while it waited", async () => {
  vi.useFakeTimers()
  const h = harness({
    open: async () => {
      h.lose()
      return true
    },
  })
  h.start()
  h.ready()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.calls.claims).toBe(0)
})

it("hands an email link to the review's tap", async () => {
  vi.useFakeTimers()
  const h = harness({ link: () => link({ flavor: "email" }) })
  h.start()
  h.ready()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.claims.state.get().gaveUp.has(FRAGMENT)).toBe(true)
  expect(h.calls.claims).toBe(0)
})

it("backs off after a failure a later try may get past, kept across a restart, and tries again", async () => {
  vi.useFakeTimers()
  const h = harness()
  h.fail(new Error("voucher read", { cause: new TimeoutError(1) }))
  h.start()
  h.ready()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.calls.claims).toBe(1)
  const state = h.claims.state.get()
  expect(state.gaveUp.has(FRAGMENT) || state.requested !== null).toBe(false)
  h.stop()
  h.start()
  await vi.advanceTimersByTimeAsync(4_000)
  expect(h.calls.claims).toBe(1)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(h.calls.claims).toBe(2)
})

describe("an automatic claim that ends without a claim", () => {
  it.each([
    ["a failure", new Error("refused"), ["refused"]],
    ["a cancelled passkey", Object.assign(new Error("closed"), { name: "NotAllowedError" }), []],
  ])("on %s, asks Home for the review and runs no more", async (_, error, shown) => {
    vi.useFakeTimers()
    const h = harness()
    h.fail(error)
    h.start()
    h.ready()
    await vi.advanceTimersByTimeAsync(0)
    const state = h.claims.state.get()
    expect(state.gaveUp.has(FRAGMENT)).toBe(true)
    expect(state.requested).toBe(FRAGMENT)
    expect(state.failures.has(FRAGMENT)).toBe(shown.length > 0)
    expect(h.calls.shown.length).toBe(shown.length)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.calls.claims).toBe(1)
  })

  it("is none for a claim the node already has: the bell follows it", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.fail(new TxInFlightError("0xclaim", new Error("lost")))
    h.start()
    h.ready()
    await vi.advanceTimersByTimeAsync(0)
    const state = h.claims.state.get()
    expect(state.gaveUp.has(FRAGMENT) || state.requested !== null).toBe(false)
    expect(state.running.has(FRAGMENT)).toBe(false)
  })
})

it("keeps a claim running when its run is let go, so no second claim starts", async () => {
  vi.useFakeTimers()
  let end: (hash: string) => void = () => {}
  let claims = 0
  const h = harness({ claim: () => (claims++, new Promise((resolve) => (end = resolve))) })
  h.start()
  h.ready()
  await vi.advanceTimersByTimeAsync(0)
  h.lose()
  h.ready()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(h.claims.state.get().running.has(FRAGMENT)).toBe(true)
  expect(claims).toBe(1)
  end("0xclaim")
  await vi.advanceTimersByTimeAsync(0)
  expect(h.claims.state.get().running.has(FRAGMENT)).toBe(false)
})
