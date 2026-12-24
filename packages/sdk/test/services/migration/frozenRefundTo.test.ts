// Old funds to L1: each refund is one relay request on the migration rail, and arrives whole.
import { describe, expect, it } from "vitest"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import { MINIMUM_RELAYED_REFUND } from "../../../src/services/migration/FrozenMetadataMigrationSource.js"
import type { FrozenAddressRefund } from "../../../src/services/migration/FrozenWithdrawalSource.js"
import { addr, DAI, refundCall } from "./frozenSourceFixture.js"
import { deposit, frozenWithdrawalFixture } from "./frozenWithdrawalFixture.js"
import { DEADLINE, txHash, USER } from "./migrationRailFixture.js"

const TO = addr("12")

/** A source, and the refunds it saved as sent. */
async function fixture(candidates: ReturnType<typeof deposit>[]) {
  const f = await frozenWithdrawalFixture(candidates)
  const saved: FrozenAddressRefund[] = []
  const onSent = (refund: FrozenAddressRefund) => void saved.push(refund)
  return { ...f, saved, onSent }
}

describe("refunding a frozen source to an L1 address", () => {
  it("asks for each batch's refund of the old portal in its own transaction, and it arrives whole", async () => {
    const f = await fixture([deposit("a", 20n * DAI), deposit("b", 30n * DAI)])
    f.held.waiting = 7n * DAI
    const cost = await f.charge({
      call: refundCall(["b"]),
      gasLimit: RELAY_GAS_LIMITS.MIGRATION_FROZEN_DEPOSIT,
    })

    const result = await f.source.refundTo(TO, { onSent: f.onSent })

    // The first batch opens the rail's allowance, and the second spends the note it left.
    expect(f.chain.sent).toEqual([
      { hash: txHash(1), entrypoint: "subscribe", railId: f.rail.railId, user: USER, charge: cost },
      { hash: txHash(2), entrypoint: "sponsor", railId: f.rail.railId, user: USER, charge: cost },
    ])
    expect(f.saved).toEqual([
      {
        ids: ["b"],
        deposits: [{ leafIndex: "b-leaf", amount: String(30n * DAI) }],
        amount: 30n * DAI,
        txHash: txHash(1),
        relay: {
          requestId: expect.stringMatching(/^0x[0-9a-f]{64}$/),
          deadline: DEADLINE,
          attempt: 0,
        },
      },
      {
        ids: ["a"],
        deposits: [{ leafIndex: "a-leaf", amount: String(20n * DAI) }],
        amount: 20n * DAI,
        txHash: txHash(2),
        relay: {
          requestId: expect.stringMatching(/^0x[0-9a-f]{64}$/),
          deadline: DEADLINE,
          attempt: 0,
        },
      },
    ])
    expect(f.saved[0]!.relay.requestId).not.toBe(f.saved[1]!.relay.requestId)
    expect(result).toEqual({ sent: f.saved, stranded: 0n, waiting: 7n * DAI })
  })

  it("leaves what is not worth a relay", async () => {
    const f = await fixture([deposit("dust", MINIMUM_RELAYED_REFUND - 1n)])

    expect(await f.source.refundTo(TO, { onSent: f.onSent })).toEqual({
      sent: [],
      stranded: MINIMUM_RELAYED_REFUND - 1n,
      waiting: 0n,
    })
    expect(f.chain.sent).toEqual([])
  })

  it("spends no sponsored send on a refund that would revert on L1", async () => {
    const f = await fixture([deposit("a", 20n * DAI)])
    f.chain.l1Reverts = true

    await expect(f.source.refundTo(TO, { onSent: f.onSent })).rejects.toThrow("execution reverted")
    expect(f.chain.sent).toEqual([])
    expect(f.saved).toEqual([])
  })

  it("offers more gas and tip for a refund whose earlier requests expired unrun", async () => {
    const f = await fixture([deposit("a", 20n * DAI)])
    const relay = { call: refundCall(["a"]), gasLimit: RELAY_GAS_LIMITS.MIGRATION_FROZEN_DEPOSIT }

    await f.source.refundTo(TO, { onSent: f.onSent, attempt: (ids) => (ids[0] === "a" ? 2 : 0) })

    expect(f.saved[0]!.relay.attempt).toBe(2)
    expect(f.chain.sent[0]!.charge).toBe(await f.charge({ ...relay, attempt: 2 }))
    expect(f.chain.sent[0]!.charge).toBeGreaterThan(await f.charge(relay))
  })

  it("never takes a refund that is on its way", async () => {
    const f = await fixture([deposit("a", 20n * DAI), deposit("b", 30n * DAI)])

    const result = await f.source.refundTo(TO, { onSent: f.onSent, skip: new Set(["b"]) })

    expect(f.saved.map((refund) => refund.ids)).toEqual([["a"]])
    expect(result.stranded).toBe(0n)
  })

  it("saves a refund before its transaction reaches the node, so a failed send can still land", async () => {
    const f = await fixture([deposit("a", 20n * DAI)])
    f.chain.sendError = { error: new Error("receipt read failed"), afterHash: true }

    await expect(f.source.refundTo(TO, { onSent: f.onSent })).rejects.toThrow("receipt read failed")
    expect(f.saved.map((refund) => refund.txHash)).toEqual([txHash(1)])
  })
})

describe("a frozen source opened for a withdrawal", () => {
  it("moves nothing in an upgrade run", async () => {
    const { source } = await fixture([deposit("a", 20n * DAI)])

    await expect(source.state()).rejects.toThrow("moves nothing in an upgrade run")
    await expect(source.recoverRemaining()).rejects.toThrow("moves nothing in an upgrade run")
    await expect(source.remainingComplete()).rejects.toThrow("moves nothing in an upgrade run")
  })
})
