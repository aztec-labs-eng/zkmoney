// When a sent refund is asked again: its request expired unrun, its carrier failed, or an older
// build broadcast it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import { RELAY_EXPIRY_MARGIN_MS } from "../../../src/relay/relayExpiry.js"
import { relayDeadline } from "../../../src/relay/relayRequest.js"
import {
  MAX_MIGRATION_RESENDS,
  MIGRATION_RESEND_AFTER_MS,
} from "../../../src/services/migration/FrozenMetadataMigrationSource.js"
import { MigrationHaltedError } from "../../../src/services/migration/metadataMigration.js"
import { addr, frozenSourceFixture, refundCall, ROUTE } from "./frozenSourceFixture.js"
import { CHECKPOINTED, DEADLINE, DROPPED, NOW_MS, txHash, USER } from "./migrationRailFixture.js"

const SENT = txHash(1)
const ID = "n300000"
const CALL = refundCall([ID])
const GAS = RELAY_GAS_LIMITS.MIGRATION_FROZEN_DEPOSIT
const FIRST_ASK = { requestId: `0x${"01".repeat(32)}` as const, deadline: DEADLINE, attempt: 0 }
/** The last instant at which a request sent at the fixture's start counts as live. */
const LIVE_UNTIL = DEADLINE * 1000 + RELAY_EXPIRY_MARGIN_MS
/** The first L1 second at which that request counts as ended. */
const ENDED_AT = LIVE_UNTIL + 1000

/** A source that holds its allowance, with one batch on L2 whose refund no relayer ran yet. */
async function fixture(sent: Partial<MigrationFundingBatch>) {
  const f = await frozenSourceFixture([], 2)
  f.saved.set("remaining-0", await f.batch(300_000, { broadcastTx: SENT, sentAt: NOW_MS, ...sent }))
  f.chain.receipts.set(SENT, CHECKPOINTED)
  f.chain.held.add(f.rail.railId)
  return { ...f, first: () => f.saved.get("remaining-0")! }
}
type Fixture = Awaited<ReturnType<typeof fixture>>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW_MS })
})
afterEach(() => {
  vi.useRealTimers()
})

describe("a refund whose relay request expired unrun", () => {
  it("is asked again in a transaction of its own, for the same call and for more", async () => {
    const f = await fixture({ call: CALL, relay: FIRST_ASK })
    f.at(ENDED_AT)

    await f.source.reconcileRemaining()

    expect(f.chain.sent).toEqual([
      {
        hash: txHash(2),
        entrypoint: "sponsor",
        railId: f.rail.railId,
        user: USER,
        charge: await f.charge({ call: CALL, gasLimit: GAS, attempt: 1 }),
      },
    ])
    expect(f.chain.sent[0]!.charge).toBeGreaterThan(await f.charge({ call: CALL, gasLimit: GAS }))
    expect(f.first()).toMatchObject({
      broadcastTx: txHash(2),
      call: CALL,
      relay: { attempt: 1, deadline: Number(relayDeadline(f.chain.now)) },
      resends: 1,
      resentAt: ENDED_AT,
    })
    expect(f.first().relay!.requestId).not.toBe(FIRST_ASK.requestId)
    // The saved call is asked byte for byte: nothing is proven again.
    expect(f.held.proven).toEqual([])
  })

  it.each<[string, (f: Fixture) => void]>([
    ["it was just sent", (f) => f.at(NOW_MS)],
    ["a relayer may still run it", (f) => f.at(LIVE_UNTIL)],
    [
      "a relayer may still run it, and L1's time cannot be read",
      (f) => {
        f.at(LIVE_UNTIL)
        f.client.getBlock = () => Promise.reject(new Error("L1 is down"))
      },
    ],
    ["only the device's clock is past its deadline", () => void vi.setSystemTime(ENDED_AT)],
  ])("is not asked while %s", async (_, pass) => {
    const f = await fixture({ call: CALL, relay: FIRST_ASK })
    const sent = f.first()
    pass(f)

    await f.source.reconcileRemaining()

    expect(f.chain.sent).toEqual([])
    expect(f.first()).toEqual(sent)
  })

  it("is asked for more each time, and stops the run once its last request expired too", async () => {
    const f = await fixture({ call: CALL, relay: FIRST_ASK })
    const ended = () => f.first().relay!.deadline * 1000 + RELAY_EXPIRY_MARGIN_MS + 1000
    const expire = () => f.at(ended())

    // Each ask lands on L2, and no relayer runs it.
    for (let ask = 0; ask < MAX_MIGRATION_RESENDS; ask++) {
      f.chain.receipts.set(f.first().broadcastTx!, CHECKPOINTED)
      expire()
      await f.source.reconcileRemaining()
    }
    f.chain.receipts.set(f.first().broadcastTx!, CHECKPOINTED)
    // L1 still runs the last request, whatever the device's clock says: the run goes on.
    vi.setSystemTime(ended())
    await f.source.reconcileRemaining()
    await expect(f.source.observeSubmitted(true)).resolves.toBe("waiting")
    expire()

    await expect(f.source.reconcileRemaining()).rejects.toBeInstanceOf(MigrationHaltedError)
    await expect(f.source.observeSubmitted(true)).resolves.toBe("unknown")

    const asked = [1, 2, 3].map((attempt) => f.charge({ call: CALL, gasLimit: GAS, attempt }))
    expect(f.chain.sent.map((sent) => sent.charge)).toEqual(await Promise.all(asked))
    expect(f.first()).toMatchObject({
      relay: { attempt: MAX_MIGRATION_RESENDS },
      resends: MAX_MIGRATION_RESENDS,
    })
  })

  it("is not asked once its refund ran on L1", async () => {
    const f = await fixture({ call: CALL, relay: FIRST_ASK })
    f.held.refunded.add(ID)
    f.at(ENDED_AT)

    await f.source.reconcileRemaining()

    expect(f.chain.sent).toEqual([])
    expect(f.first()).toMatchObject({ refunded: true, broadcastTx: SENT })
  })

  it("waits, with no error, while the rail refuses today's L1 fees", async () => {
    const f = await fixture({ call: CALL, relay: FIRST_ASK })
    const sent = f.first()
    f.at(ENDED_AT)
    f.chain.baseFee *= 100n

    await f.source.reconcileRemaining()

    expect(f.chain.sent).toEqual([])
    expect(f.first()).toEqual(sent)

    f.chain.baseFee /= 100n
    await f.source.reconcileRemaining()

    expect(f.first()).toMatchObject({ broadcastTx: txHash(2), relay: { attempt: 1 } })
  })
})

describe("a refund whose transaction never landed", () => {
  it("is asked again at once, for the same call and for no more", async () => {
    const f = await fixture({ call: CALL, relay: FIRST_ASK })
    f.chain.receipts.set(SENT, DROPPED)

    await f.source.reconcileRemaining()

    expect(f.chain.sent.map((sent) => sent.charge)).toEqual([
      await f.charge({ call: CALL, gasLimit: GAS }),
    ])
    expect(f.first()).toMatchObject({
      broadcastTx: txHash(2),
      call: CALL,
      relay: { attempt: 0 },
      resends: 1,
    })
  })
})

describe("a refund an older build broadcast", () => {
  const SUBSIDY = addr("5b")
  /** What that build saved: the old portal's refund calldata, addressed to its subsidy. */
  const broadcast = (sent: Partial<MigrationFundingBatch>): Partial<MigrationFundingBatch> => ({
    ...sent,
    operation: {
      target: SUBSIDY,
      payoutToken: addr("da"),
      calldata: CALL.data,
      condition: { kind: 0, token: addr("00"), recipient: addr("00") },
    },
  })
  const olderBuild = async (sent: Partial<MigrationFundingBatch>) => {
    const f = await fixture(broadcast(sent))
    const saved = f.first()
    f.saved.set("remaining-0", { ...saved, direct: { ...saved.direct!, subsidy: SUBSIDY } })
    return f
  }
  const TWO_HOURS_AGO = NOW_MS - MIGRATION_RESEND_AFTER_MS
  /** That build sent it again as often as it would, and no relayer ran it. */
  const SENT_AGAIN = {
    sentAt: TWO_HOURS_AGO - 1,
    resends: MAX_MIGRATION_RESENDS,
    resentAt: TWO_HOURS_AGO,
  }

  it.each([
    ["sent it once", { sentAt: TWO_HOURS_AGO }],
    ["sent it again as often as it would", SENT_AGAIN],
  ])("is asked of the old portal through the relay, once, when that build %s", async (_, sent) => {
    const f = await olderBuild(sent)

    await f.source.reconcileRemaining()
    // Its request is on L2 and live: the next pass leaves it alone.
    f.chain.receipts.set(f.first().broadcastTx!, CHECKPOINTED)
    await f.source.reconcileRemaining()

    expect(f.chain.sent).toEqual([
      {
        hash: txHash(2),
        entrypoint: "sponsor",
        railId: f.rail.railId,
        user: USER,
        charge: await f.charge({ call: CALL, gasLimit: GAS }),
      },
    ])
    expect(f.first()).toMatchObject({
      broadcastTx: txHash(2),
      call: { to: ROUTE.sourcePortal, data: CALL.data },
      relay: { attempt: 0, deadline: DEADLINE },
      resends: 0,
    })
    expect(f.held.proven).toEqual([])
  })

  it("is asked for more once its request expires, however often that build sent it", async () => {
    const f = await olderBuild(SENT_AGAIN)
    await f.source.reconcileRemaining()
    f.chain.receipts.set(f.first().broadcastTx!, CHECKPOINTED)
    f.at(ENDED_AT)

    await f.source.reconcileRemaining()

    expect(f.chain.sent.map((sent) => sent.charge)).toEqual([
      await f.charge({ call: CALL, gasLimit: GAS }),
      await f.charge({ call: CALL, gasLimit: GAS, attempt: 1 }),
    ])
    expect(f.first()).toMatchObject({ relay: { attempt: 1 }, resends: 1 })
  })

  it("is left to that build's relayer for two hours after its last send", async () => {
    const f = await olderBuild({ sentAt: TWO_HOURS_AGO + 1 })
    const sent = f.first()

    await f.source.reconcileRemaining()

    expect(f.chain.sent).toEqual([])
    expect(f.first()).toEqual(sent)
  })
})
