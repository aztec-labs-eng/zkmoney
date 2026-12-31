// @vitest-environment node
/**
 * A landed broadcast that recorded its relay requests is owed again only for a held token that
 * none of them is open for, and a sign-up's only once none of them can run.
 */
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import { RELAY_EXPIRY_MARGIN_MS } from "@obsidion/sdk"
import {
  UNRECORDED_REQUEST_WAIT_MS,
  type BroadcastRelay,
} from "../../../src/engine/deposits/broadcastRelays"
import { sipaCursorKey } from "../../../src/engine/deposits/sipaDeposits"
import { DAI, PORTAL, pipelineWorld, RECIPIENT, TUPLE, USDC, type PipelineWorld } from "./world"

const ONE = 10n ** 18n
const USDC_ONE = 10n ** 6n
const EXECUTOR = "0x00000000000000000000000000000000000000e8" as Address
const RELAY_TUPLE = { ...TUPLE, relayExecutor: EXECUTOR }
const ID_A = `0x${"a1".repeat(32)}` as Hex
const ID_B = `0x${"b2".repeat(32)}` as Hex

const seconds = (ms: number) => Math.floor(ms / 1000)
const DAY = 86_400_000
/** A first request for `token`, made `age` ms ago for a day. */
const relay = (token: Address, requestId: Hex, age: number): BroadcastRelay => ({
  token: token.toLowerCase() as Address,
  requestId,
  deadline: seconds(Date.now() - age + DAY),
  attempt: 0,
})
const live = (token: Address, id: Hex) => relay(token, id, 60_000)
const expired = (token: Address, id: Hex) => ({
  ...relay(token, id, DAY + RELAY_EXPIRY_MARGIN_MS + 60_000),
  attempt: 1,
})

const DEPOSIT = { kind: "deposit", source: { type: "slot" } } as const
const SIGN_UP = {
  kind: "registration",
  source: { type: "registration", account: `0x${"ac".repeat(20)}` },
} as const

/**
 * A world whose address 1 holds `held`, after its funded broadcast, `owes`, landed with `relays`. A
 * broadcast with no requests on record is owed again once it is `overdue`, so each case sets the
 * age at which that rule would answer the other way. The device's clock runs `ahead` ms before L1's.
 */
async function landed(
  relays: BroadcastRelay[],
  held: Address[],
  overdue: boolean,
  owes: typeof DEPOSIT | typeof SIGN_UP = DEPOSIT,
  ahead = 0,
) {
  const w = await pipelineWorld()
  w.l1.relayExecutor(EXECUTOR)
  w.l1.genesis = BigInt(seconds(Date.now() - ahead)) - w.l1.timeOf(w.l1.head) + w.l1.genesis
  await w.db.write(async (tx) =>
    tx.put(sipaCursorKey(PORTAL, RECIPIENT.toString()), String(w.l1.head - 1n)),
  )
  const sipa = await w.announced(1)
  await w.saved(sipa, {
    phase: "sweeping",
    startTime: Date.now() - (overdue ? UNRECORDED_REQUEST_WAIT_MS : 60_000),
    observedFrom: (w.l1.head - 1_000n).toString(),
  })
  const owed = { ...owes, fundedAt: 1 }
  await w.store.apply(sipa.address, { type: "broadcastOwed", address: sipa.address, owed, at: 1 })
  await w.store.apply(sipa.address, { type: "broadcastProving", operationId: "op" })
  await w.store.apply(sipa.address, {
    type: "broadcastSent",
    tokens: relays.map((r) => r.token),
    relays,
  })
  await w.store.apply(sipa.address, { type: "broadcastLanded" })
  for (const token of held) w.l1.setBalance(sipa.address, token, token === USDC ? USDC_ONE : ONE)
  return { w, sipa }
}

const scan = (w: PipelineWorld) => w.scan({ tuple: RELAY_TUPLE })

describe("a landed broadcast's relay requests", () => {
  it.each<[string, BroadcastRelay[], Address[], Hex[], boolean]>([
    ["leaves a token whose request can still run", [live(DAI, ID_A)], [DAI], [], false],
    ["asks again for a token whose retry expired", [expired(DAI, ID_A)], [DAI], [], true],
    [
      "asks again for funds that came after the request ran",
      [live(DAI, ID_A)],
      [DAI],
      [ID_A],
      true,
    ],
    ["asks for a held token that has no request", [live(DAI, ID_A)], [DAI, USDC], [], true],
    [
      "leaves every held token whose request can still run",
      [live(DAI, ID_A), live(USDC, ID_B)],
      [DAI, USDC],
      [],
      false,
    ],
  ])("%s", async (_name, relays, held, ran, republished) => {
    const { w, sipa } = await landed(relays, held, !republished)
    for (const id of ran) w.l1.relaysRun.add(id)

    expect(await scan(w)).toMatchObject({ republished: republished ? 1 : 0 })
    expect((await w.get(sipa.address))?.broadcast).toMatchObject({
      state: republished ? "queued" : "landed",
      relays,
    })
  })

  it.each<[string, BroadcastRelay[], boolean]>([
    ["waits while a request for another held token can run", [live(DAI, ID_A)], false],
    ["asks again once every request expired", [expired(DAI, ID_A)], true],
  ])("of a sign-up, whose name registers once, %s", async (_name, relays, republished) => {
    const { w, sipa } = await landed(relays, [DAI, USDC], !republished, SIGN_UP)

    expect(await scan(w)).toMatchObject({ republished: republished ? 1 : 0 })
    expect((await w.get(sipa.address))?.broadcast?.state).toBe(republished ? "queued" : "landed")
  })

  it("leaves a token whose request L1 can still run, on a device whose clock is hours ahead", async () => {
    const past = expired(DAI, ID_A)
    const { w, sipa } = await landed([past], [DAI], false, DEPOSIT, 2 * RELAY_EXPIRY_MARGIN_MS)

    expect(await scan(w)).toMatchObject({ republished: 0 })
    expect((await w.get(sipa.address))?.broadcast?.state).toBe("landed")
  })

  it("reads the receipts of a pass in one request, however many requests the records hold", async () => {
    const { w } = await landed([live(DAI, ID_A), live(USDC, ID_B)], [DAI, USDC], false)
    const before = w.l1.count({ fn: "aggregate3" })

    await scan(w)

    expect(w.l1.count({ fn: "receipts" })).toBe(0)
    expect(w.l1.count({ fn: "aggregate3" }) - before).toBe(2)
  })
})
