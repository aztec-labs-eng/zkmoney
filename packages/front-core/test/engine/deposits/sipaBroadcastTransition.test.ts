import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import {
  sipaDepositTransition,
  type SipaDepositEvent,
} from "../../../src/engine/deposits/sipaDepositTransition"
import type {
  BroadcastState,
  SipaBroadcast,
  SipaDeposit,
} from "../../../src/engine/deposits/sipaDeposits"

const NOW = 1_000_000
const SIPA = "0x00000000000000000000000000000000000000a1" as Address
const STATES: (BroadcastState | "none")[] = ["none", "queued", "proving", "sent", "landed"]

const job = (state: BroadcastState, over: Partial<SipaBroadcast> = {}): SipaBroadcast => ({
  kind: "deposit",
  source: { type: "slot" },
  state,
  createdAt: 1,
  failures: 0,
  ...(state === "queued" ? {} : { operationId: "op" }),
  ...over,
})

const record = (broadcast?: SipaBroadcast): SipaDeposit => ({
  sipaAddress: SIPA,
  version: 2,
  recipientL2Address: "0xrecipient",
  messageSecret: "0xsecret",
  recipientHash: "0xhash",
  recoveryAddress: "",
  l1ChainId: 1,
  networkId: "0xnet",
  amountAtomic: "0",
  tokenSymbol: "DAI",
  phase: "broadcast",
  startTime: 1,
  ...(broadcast ? { broadcast } : {}),
})

const owed: Extract<SipaDepositEvent, { type: "broadcastOwed" }> = {
  type: "broadcastOwed",
  address: SIPA,
  owed: { kind: "deposit", source: { type: "slot" } },
  at: NOW,
}

/**
 * Every broadcast event, and the state it leaves a broadcast in from each state: a state,
 * `undefined` when the record is left as it is, or `null` when the broadcast leaves it.
 */
const TABLE: [string, SipaDepositEvent, (from: BroadcastState | "none") => unknown][] = [
  ["broadcastOwed", owed, (from) => (from === "none" ? "queued" : undefined)],
  ["broadcastRetry", { type: "broadcastRetry" }, () => undefined],
  [
    "broadcastProving",
    { type: "broadcastProving", operationId: "op" },
    (from) => (from === "none" || from === "landed" ? undefined : "proving"),
  ],
  [
    "broadcastSent",
    { type: "broadcastSent", tokens: [] },
    (from) => (from === "proving" ? "sent" : undefined),
  ],
  [
    "broadcastLanded",
    { type: "broadcastLanded" },
    (from) => (from === "none" || from === "landed" ? undefined : "landed"),
  ],
  [
    "broadcastFailed",
    { type: "broadcastFailed", failure: { code: "deposit.broadcastFailed" }, at: NOW },
    (from) => (from === "none" || from === "landed" ? undefined : "queued"),
  ],
  [
    "broadcastDeferred",
    { type: "broadcastDeferred", until: NOW + 5, wait: "unlock" },
    (from) => (from === "none" || from === "landed" ? undefined : "queued"),
  ],
  [
    "broadcastInterrupted",
    { type: "broadcastInterrupted" },
    (from) => (from === "proving" ? "queued" : undefined),
  ],
  [
    "broadcastAbandoned",
    { type: "broadcastAbandoned" },
    (from) => (from === "none" || from === "landed" ? undefined : null),
  ],
  [
    "broadcastRepublish",
    { type: "broadcastRepublish", sinceBlock: 9, at: NOW },
    // One in flight may carry no sweep, so it stays unmarked and is asked again once it lands.
    (from) => (from === "landed" || from === "queued" ? "queued" : undefined),
  ],
  [
    "broadcastReopened",
    { type: "broadcastReopened" },
    (from) => (from === "landed" ? "queued" : undefined),
  ],
  [
    "broadcastDemoted",
    { type: "broadcastDemoted", operationId: "op" },
    (from) => (from === "landed" ? "sent" : undefined),
  ],
  [
    "broadcastDemoted of an earlier attempt",
    { type: "broadcastDemoted", operationId: "earlier" },
    () => undefined,
  ],
]

describe("sipaDepositTransition: broadcasts", () => {
  for (const [name, event, expected] of TABLE)
    for (const from of STATES)
      it(`${name} from ${from}`, () => {
        const before = record(from === "none" ? undefined : job(from))
        const next = sipaDepositTransition(before, event, NOW)
        const want = expected(from)
        if (want === undefined) return expect(next).toBeUndefined()
        expect(next).toBeTruthy()
        if (want === null) return expect(next!.broadcast).toBeUndefined()
        expect(next!.broadcast?.state).toBe(want)
      })

  it("owes a broadcast for an address with no record in a record that holds only it", () => {
    expect(sipaDepositTransition(undefined, owed, NOW)).toMatchObject({
      sipaAddress: SIPA,
      recipientL2Address: "",
      phase: "resolved",
      broadcast: { state: "queued", createdAt: NOW, failures: 0 },
    })
  })

  it("owes a broadcast whose Operation holds its hash as sent, and only moves an owed one's evidence", () => {
    const sent = sipaDepositTransition(
      undefined,
      { ...owed, owed: { ...owed.owed, operationId: "op" } },
      NOW,
    )
    expect(sent?.broadcast).toMatchObject({ state: "sent", operationId: "op" })
    const funded = sipaDepositTransition(
      record(job("queued", { failures: 3, retryAt: NOW + 9 })),
      { ...owed, owed: { ...owed.owed, fundedAt: 6 } },
      NOW,
    )
    expect(funded?.broadcast).toMatchObject({ fundedAt: 6, failures: 3, retryAt: undefined })
  })

  it("backs a failure off longer each time, and a retry clears it while queued", () => {
    const failed = sipaDepositTransition(
      record(job("proving", { failures: 1 })),
      { type: "broadcastFailed", failure: { code: "deposit.broadcastDropped" }, at: NOW },
      NOW,
    )
    expect(failed?.broadcast).toMatchObject({
      failures: 2,
      retryAt: NOW + 60_000,
      failure: { code: "deposit.broadcastDropped" },
    })
    const retried = sipaDepositTransition(failed!, { type: "broadcastRetry" }, NOW)
    expect(retried?.broadcast).toMatchObject({ failures: 0, retryAt: undefined })
  })

  const A = "0x00000000000000000000000000000000000000aa" as Address
  it.each<[string, BroadcastState, Address[] | undefined, SipaDepositEvent, Address[] | undefined]>(
    [
      ["a send sets its tokens", "proving", undefined, { type: "broadcastSent", tokens: [A] }, [A]],
      ["landing keeps them", "sent", [A], { type: "broadcastLanded" }, [A]],
      [
        "a republish keeps them until its own send",
        "landed",
        [A],
        { type: "broadcastRepublish", sinceBlock: 9, at: NOW },
        [A],
      ],
    ],
  )("%s", (_name, from, tokens, event, want) => {
    const next = sipaDepositTransition(record(job(from, { tokens })), event, NOW)
    expect(next?.broadcast?.tokens).toEqual(want)
  })

  const RELAY = {
    token: A,
    requestId: `0x${"01".repeat(32)}`,
    deadline: 9,
    attempt: 0,
  } as const
  const NEXT = { ...RELAY, requestId: `0x${"02".repeat(32)}`, attempt: 1 } as const
  const OTHER = { ...RELAY, token: "0x00000000000000000000000000000000000000bb" } as const
  it.each<[string, Partial<SipaBroadcast>, SipaDepositEvent, Partial<SipaBroadcast>]>([
    [
      "a send holds its requests apart until it lands",
      { state: "proving", relays: [RELAY, OTHER] },
      { type: "broadcastSent", tokens: [A], relays: [NEXT] },
      { relays: [RELAY, OTHER], sentRelays: [NEXT] },
    ],
    [
      "a landing takes each token's request from the send",
      { state: "sent", relays: [RELAY, OTHER], sentRelays: [NEXT] },
      { type: "broadcastLanded" },
      { relays: [OTHER, NEXT], sentRelays: undefined },
    ],
    [
      "a landing of a send that asked nothing records that it asked nothing",
      { state: "sent", sentRelays: [] },
      { type: "broadcastLanded" },
      { relays: [], sentRelays: undefined },
    ],
    [
      "a landing found on chain keeps what is on record",
      { state: "queued", relays: [RELAY] },
      { type: "broadcastLanded" },
      { relays: [RELAY], sentRelays: undefined },
    ],
    [
      "a failed send leaves the landed requests as they were",
      { state: "sent", relays: [RELAY], sentRelays: [NEXT] },
      { type: "broadcastFailed", failure: { code: "deposit.broadcastDropped" }, at: NOW },
      { relays: [RELAY] },
    ],
    [
      "a republish keeps the requests the next send reads",
      { state: "landed", relays: [RELAY] },
      { type: "broadcastRepublish", sinceBlock: 9, at: NOW },
      { relays: [RELAY] },
    ],
    [
      "a reopening keeps the requests, and none of its last attempt",
      { state: "landed", relays: [RELAY], failures: 2 },
      { type: "broadcastReopened" },
      { relays: [RELAY], failures: 0, operationId: undefined },
    ],
    [
      "a reorg puts the requests of the tx it took back in flight, and leaves the earlier ones",
      { state: "landed", tokens: [A], relays: [OTHER, NEXT] },
      { type: "broadcastDemoted", operationId: "op" },
      { state: "sent", relays: [OTHER], sentRelays: [NEXT] },
    ],
    [
      "a reorg leaves requests that are unknown unknown",
      { state: "landed" },
      { type: "broadcastDemoted", operationId: "op" },
      { state: "sent", relays: undefined, sentRelays: undefined },
    ],
  ])("%s", (_name, from, event, want) => {
    const next = sipaDepositTransition(record(job(from.state ?? "queued", from)), event, NOW)
    expect(next?.broadcast).toMatchObject(want)
  })

  it("lands a republished broadcast only from its block on, with its funds first", () => {
    const next = sipaDepositTransition(
      record(job("landed")),
      { type: "broadcastRepublish", sinceBlock: 9, at: NOW },
      NOW,
    )
    expect(next?.broadcast).toMatchObject({
      state: "queued",
      republishSince: 9,
      fundedAt: NOW,
      operationId: undefined,
    })
  })

  it("marks a broadcast still owed funded when republished, keeping its progress", () => {
    const next = sipaDepositTransition(
      record(job("queued", { failures: 2, retryAt: NOW + 9 })),
      { type: "broadcastRepublish", sinceBlock: 9, at: NOW },
      NOW,
    )
    expect(next?.broadcast).toMatchObject({ fundedAt: NOW, retryAt: undefined, failures: 2 })
    expect(next?.broadcast?.republishSince).toBeUndefined()
  })

  it("owes a resweepable address with no broadcast one its record rebuilds", () => {
    const origin = (resweepable: boolean) =>
      ({ protocol: "legacy-eoa", resweepable } as SipaDeposit["origin"])
    const republish: SipaDepositEvent = { type: "broadcastRepublish", sinceBlock: 9, at: NOW }

    expect(
      sipaDepositTransition({ ...record(), origin: origin(true) }, republish, NOW)?.broadcast,
    ).toEqual({
      kind: "deposit",
      source: { type: "slot" },
      state: "queued",
      createdAt: NOW,
      failures: 0,
      fundedAt: NOW,
      republishSince: 9,
    })
    expect(
      sipaDepositTransition({ ...record(), origin: origin(false) }, republish, NOW),
    ).toBeUndefined()
  })

  it("moves an owed slot to the front once funds arrive", () => {
    const funded = sipaDepositTransition(
      record(job("queued", { retryAt: NOW + 9 })),
      { type: "observed", fields: { amountAtomic: "1500000000000000000" } },
      NOW,
    )
    expect(funded?.broadcast).toMatchObject({ fundedAt: NOW, retryAt: undefined })
    const sent = sipaDepositTransition(
      record(job("queued")),
      { type: "fundingSent", fields: { fundingTxHash: "0xf" as Address } },
      NOW,
    )
    expect(sent?.broadcast?.fundedAt).toBe(NOW)
  })
})
