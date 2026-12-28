// @vitest-environment node
/**
 * A registration's broadcasts: the first publishes the address and its recovery entries, and a later
 * one trades a deposit receipt for the sweep of the deposit.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { BroadcastRelay } from "@obsidion/front-core"
import { closeTestSession } from "../../support/page"
import {
  CLAIM_NONCE,
  COMMITMENT,
  DAI,
  FACTORY,
  FAR,
  late,
  live,
  owing,
  PAYLOAD,
  R,
  RECEIPT,
  SALT,
  SIPA,
  sweepData,
  sweepOf,
  TUPLE,
  USDC,
  USER,
  WAITS_ON_RELAY,
} from "../../support/registrationBroadcasts"
import { seedRegistrationRail, storedRegistration } from "../../support/registrationFixtures"
import { SIGN_UP_RELAY_DEADLINE, TX_HASH } from "../../support/relayBatches"

afterEach(async () => {
  vi.unstubAllGlobals()
  await closeTestSession()
})

describe("a registration's first broadcast", () => {
  it.each<[string, Address[]]>([
    ["an address that holds nothing yet", []],
    ["an address that holds funds, whose sweep a later one requests", [DAI, USDC]],
  ])("subscribes with the event and the recovery entries alone of %s", async (_, held) => {
    const { send, batches, asked, reported, session } = await owing({ held })

    expect(await send()).toBe(TX_HASH)

    const [batch] = batches()
    expect(batch).toMatchObject({
      entrypoint: "subscribe",
      gate: { name: "_gate_name_claim" },
      user: USER.toString(),
      charge: 0n,
    })
    expect(batch!.calls.map(({ name }) => name)).toEqual(["notify_sipa_recipient", "post"])
    expect(batch!.calls[0]).toMatchObject({
      to: TUPLE.l2Token,
      args: {
        recipient: USER.toString(),
        shared_secret_salt: BigInt(SALT),
        resweepable: false,
        intent_hash_hi: BigInt(PAYLOAD.sipaArgs.intentHash) >> 128n,
        intent_hash_lo: BigInt(PAYLOAD.sipaArgs.intentHash) & ((1n << 128n) - 1n),
      },
    })
    expect(batch!.calls[1]!.args).toMatchObject({ count: 1n })
    expect(asked).toEqual([])
    expect(reported).toEqual([{ txHash: TX_HASH, tokens: [], relays: [] }])
    expect((await storedRegistration(SIPA))?.broadcast).toBe(true)
    // The claim the batch subscribed against stays for the next one.
    expect(await session.nameClaims.get(USER.toString())).toMatchObject({
      handle: "taga",
      nonce: CLAIM_NONCE.toString(),
      deadline: FAR.toString(),
      signature: "0x0d",
    })
  })
})

describe("a registration's later broadcast", () => {
  it("trades the receipt of its deposit for the sweep, with no recovery entry", async () => {
    const { send, batches, asked, reported } = await owing({ posted: true, held: [DAI] })

    expect(await send()).toBe(TX_HASH)

    expect(asked).toEqual([sweepData(DAI)])
    const [batch] = batches()
    expect(batch).toMatchObject({
      entrypoint: "subscribe",
      user: USER.toString(),
      gate: {
        name: "_gate_deposit_receipt",
        args: {
          user: USER.toString(),
          r: R.toBigInt(),
          valid_until: BigInt(RECEIPT.validUntil),
          receipt_sig: Array(64).fill(0x5an),
        },
      },
    })
    expect(batch!.calls.map(({ name }) => name)).toEqual(["notify_sipa_recipient", "relay"])
    expect(batch!.relays).toEqual([
      { ...(await sweepOf(DAI)), gasLimit: 1_050_000n, deadline: SIGN_UP_RELAY_DEADLINE },
    ])
    expect(reported).toEqual([
      {
        txHash: TX_HASH,
        tokens: [DAI],
        relays: [
          {
            token: DAI,
            requestId: expect.stringMatching(/^0x[0-9a-f]{64}$/),
            requestedAt: expect.any(Number),
            deadline: SIGN_UP_RELAY_DEADLINE,
            attempt: 0,
          },
        ],
      },
    ])
  })

  it.each<[string, Address[], Address[], Address]>([
    ["the first of the held tokens", [DAI, USDC], [], DAI],
    ["the one held token that pays for the registration", [DAI, USDC], [DAI], USDC],
  ])("requests one sweep, of %s", async (_, held, short, swept) => {
    const { send, batches, asked, reported } = await owing({ posted: true, held, short })

    expect(await send()).toBe(TX_HASH)

    expect(asked).toEqual([sweepData(swept)])
    expect(batches()[0]!.relays).toMatchObject([await sweepOf(swept)])
    expect(reported[0]).toMatchObject({ tokens: [swept], relays: [{ token: swept }] })
  })

  it("asks again, with more gas, for a sweep no relayer ran", async () => {
    const { send, batches, reported } = await owing({ posted: true, held: [DAI] })

    expect(await send([late(DAI)])).toBe(TX_HASH)

    expect(batches()[0]!.relays).toMatchObject([{ ...(await sweepOf(DAI)), gasLimit: 1_312_500n }])
    expect(reported[0]!.relays).toMatchObject([{ token: DAI, attempt: 1 }])
  })

  it.each<[string, Address[], BroadcastRelay[]]>([
    ["the address holds nothing", [], []],
    ["the held token has an awaited request", [DAI], [live(DAI)]],
    ["another held token has an awaited request", [DAI, USDC], [live(DAI)]],
  ])("waits, before it rebuilds a payload, while %s", async (_, held, relays) => {
    const { send, batches, asked } = await owing({ posted: true, held, payload: null })

    expect(await send(relays)).toEqual(WAITS_ON_RELAY)
    expect(asked).toEqual([])
    expect(batches()).toEqual([])
  })

  it("asks for no receipt while the address holds too little to register", async () => {
    const { send, batches, asked } = await owing({ posted: true, held: [DAI], short: [DAI] })

    expect(await send()).toEqual(WAITS_ON_RELAY)
    expect(asked).toEqual([])
    expect(batches()).toEqual([])
  })

  const refused = (status: number, reason: string, retryAfterSec?: number) => () =>
    Response.json(
      { error: "refused", reason },
      { status, headers: retryAfterSec ? { "Retry-After": String(retryAfterSec) } : {} },
    )

  it.each<[string, () => Response, number]>([
    ["its L1 does not show the deposit yet", refused(409, "sweep_reverts"), 30_000],
    ["the name must wait for its next one", refused(409, "receipt_held", 1_200), 1_200_000],
    ["every receipt is taken", refused(503, "receipts_full", 60), 60_000],
    ["it limits the caller's rate", refused(429, "", 90), 90_000],
  ])("waits as long as the service asks while it gives no receipt: %s", async (_, receipt, ms) => {
    const { send, batches } = await owing({ posted: true, held: [DAI], receipt })
    const before = Date.now()

    const sent = (await send()) as { deferred: { until: number; wait: string } }

    expect(sent).toEqual(WAITS_ON_RELAY)
    expect(sent.deferred.until - before).toBeGreaterThanOrEqual(ms)
    expect(sent.deferred.until - Date.now()).toBeLessThanOrEqual(ms)
    expect(batches()).toEqual([])
  })

  it("fails on a refusal that time does not lift", async () => {
    const { send, batches } = await owing({
      posted: true,
      held: [DAI],
      receipt: refused(400, "not the calldata of a registration sweep"),
    })

    await expect(send()).rejects.toMatchObject({ code: "accountService.refused" })
    expect(batches()).toEqual([])
  })

  it("keeps a request only until the claim it rides lapses", async () => {
    const lapsing = { ...PAYLOAD, domainAuth: { ...PAYLOAD.domainAuth, deadline: 1_900_000_000n } }
    const { send, batches, reported } = await owing({ posted: true, held: [DAI], payload: lapsing })

    expect(await send()).toBe(TX_HASH)

    // The ledger holds the request for its full term; the sweep it runs would revert past the claim.
    expect(batches()[0]!.relays).toMatchObject([{ deadline: SIGN_UP_RELAY_DEADLINE }])
    expect(reported[0]!.relays).toMatchObject([{ token: DAI, deadline: 1_900_000_000 }])
  })

  it("requests the sweep of a re-signed quote's address without posting its entries again", async () => {
    // Re-signing a quote resets the record, and a landed job is owed again from a block.
    const { send, batches } = await owing({ held: [DAI], over: { broadcast: false } })

    expect(await send([], 7)).toBe(TX_HASH)

    expect(batches()[0]!.calls.map(({ name }) => name)).toEqual(["notify_sipa_recipient", "relay"])
    expect((await storedRegistration(SIPA))?.broadcast).toBe(true)
  })
})

describe("a registration's landing without its event", () => {
  it.each<[string, boolean, Address[], BroadcastRelay[] | undefined, boolean, number?]>([
    ["holds while a request is awaited, whatever it sweeps", true, [DAI, USDC], [live(DAI)], true],
    ["is owed again once no request for held funds is awaited", true, [DAI], [late(DAI)], false],
    ["never holds for a job that keeps no requests", true, [], undefined, false],
    ["never holds before the recovery entries are posted", false, [], [], false],
    [
      "never holds for a retired address, whatever was requested",
      true,
      [DAI],
      [live(DAI)],
      false,
      5,
    ],
  ])("%s", async (_, posted, held, relays, covered, retiredAt) => {
    const { landed, record } = await owing({ posted, held, over: { retiredAt } })
    await seedRegistrationRail(record, {
      phase: "resolved",
      origin: {
        protocol: "factory",
        sipaFactory: FACTORY,
        implementation: PAYLOAD.sipaArgs.implementation,
        intentHash: PAYLOAD.sipaArgs.intentHash,
        resweepable: false,
        recoveryAccount: `0x${"4e".repeat(20)}`,
        recoveryCommitment: COMMITMENT,
        accountFactory: `0x${"af".repeat(20)}`,
        forwardingTable: TUPLE.forwardingTable as Address,
      },
    })

    expect(await landed(relays)).toBe(covered)
  })
})
