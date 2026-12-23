// Sending the planned batches: each is one transaction on the migration rail that asks a relayer
// for its refund of the old portal.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import {
  migrationRefundGasLimit,
  type FrozenRefundCandidate,
} from "../../../src/services/migration/FrozenMetadataMigrationSource.js"
import { ApprovalNeededError } from "../../../src/services/migration/metadataMigration.js"
import { frozenSourceFixture, refundCall } from "./frozenSourceFixture.js"
import { DEADLINE, NOW_MS, txHash, USER } from "./migrationRailFixture.js"

const candidate = (
  id: string,
  amount: bigint,
  kind: FrozenRefundCandidate["kind"] = "frozen-deposit",
): FrozenRefundCandidate => ({ id, amount: String(amount), kind })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW_MS })
})
afterEach(() => {
  vi.useRealTimers()
})

describe("the gas limit of a refund of notes", () => {
  const { MIGRATION_FROZEN_NOTES_ONE_NOTE, MIGRATION_FROZEN_NOTES_TEN_NOTES, MIGRATION_CAP } =
    RELAY_GAS_LIMITS

  it.each([
    [1, MIGRATION_FROZEN_NOTES_ONE_NOTE],
    [2, MIGRATION_FROZEN_NOTES_TEN_NOTES],
    [10, MIGRATION_FROZEN_NOTES_TEN_NOTES],
  ])("is a measured one up to the measured count: %i", (count, limit) => {
    expect(migrationRefundGasLimit("note", count)).toBe(limit)
    expect(migrationRefundGasLimit("escrow-note", count)).toBe(limit)
  })

  it("grows by the measured slope with each note past the measured count", () => {
    const slope = (MIGRATION_FROZEN_NOTES_TEN_NOTES - MIGRATION_FROZEN_NOTES_ONE_NOTE) / 9n
    const eleven = migrationRefundGasLimit("note", 11)
    const twenty = migrationRefundGasLimit("note", 20)

    expect(eleven - MIGRATION_FROZEN_NOTES_TEN_NOTES).toBeGreaterThanOrEqual(slope)
    expect(twenty - eleven).toBe(9n * (eleven - MIGRATION_FROZEN_NOTES_TEN_NOTES))
    expect(twenty).toBeLessThan(MIGRATION_CAP)
  })

  it("never passes the most the rail lets a refund set", () => {
    expect(migrationRefundGasLimit("note", 10_000)).toBe(MIGRATION_CAP)
  })
})

describe("sending the planned batches", () => {
  it("asks for each batch's refund in a transaction of its own, before any refund ran on L1", async () => {
    const f = await frozenSourceFixture([candidate("a", 30n), candidate("b", 20n)])
    const cost = await f.charge({
      call: refundCall(["a"]),
      gasLimit: RELAY_GAS_LIMITS.MIGRATION_FROZEN_DEPOSIT,
    })
    await f.source.prepareRemaining()

    await f.source.recoverRemaining()

    // The first batch opens the rail's allowance, and the second spends the note it left.
    expect(f.chain.sent).toEqual([
      { hash: txHash(1), entrypoint: "subscribe", railId: f.rail.railId, user: USER, charge: cost },
      { hash: txHash(2), entrypoint: "sponsor", railId: f.rail.railId, user: USER, charge: cost },
    ])
    expect(f.saved.get("remaining-0")).toMatchObject({
      broadcastTx: txHash(1),
      sentAt: NOW_MS,
      call: refundCall(["a"]),
      relay: {
        requestId: expect.stringMatching(/^0x[0-9a-f]{64}$/),
        deadline: DEADLINE,
        attempt: 0,
      },
    })
    expect(f.saved.get("remaining-1")).toMatchObject({
      broadcastTx: txHash(2),
      call: refundCall(["b"]),
      relay: { deadline: DEADLINE, attempt: 0 },
    })
    expect(f.saved.get("remaining-0")!.resends).toBeUndefined()
  })

  it.each([
    ["one note", [candidate("n", 5n, "note")], RELAY_GAS_LIMITS.MIGRATION_FROZEN_NOTES_ONE_NOTE],
    [
      "several notes",
      [candidate("n", 5n, "note"), candidate("m", 6n, "note")],
      RELAY_GAS_LIMITS.MIGRATION_FROZEN_NOTES_TEN_NOTES,
    ],
    ["a deposit", [candidate("d", 5n)], RELAY_GAS_LIMITS.MIGRATION_FROZEN_DEPOSIT],
    [
      "a deposit that never reached the old rollup",
      [candidate("u", 5n, "unprocessed-deposit")],
      RELAY_GAS_LIMITS.MIGRATION_UNPROCESSED_DEPOSIT,
    ],
  ])("offers the measured gas of a refund of %s", async (_, candidates, gasLimit) => {
    const f = await frozenSourceFixture(candidates)
    await f.source.prepareRemaining()

    await f.source.recoverRemaining()

    const { call } = f.saved.get("remaining-0")!
    expect(f.chain.sent.map((sent) => sent.charge)).toEqual([
      await f.charge({ call: call!, gasLimit }),
    ])
  })

  it("sends nothing while the rail refuses today's L1 fees, and names why", async () => {
    const f = await frozenSourceFixture([candidate("a", 30n)])
    await f.source.prepareRemaining()
    f.chain.baseFee *= 100n

    await expect(f.source.recoverRemaining()).rejects.toSatisfy(
      (error) => error instanceof WalletError && error.code === "sponsorship.feesTooHigh",
    )

    expect(f.chain.sent).toEqual([])
    expect(f.saved.get("remaining-0")!.broadcastTx).toBeUndefined()
  })

  it("never plans a batch itself: uncovered funds wait for the user's approval", async () => {
    const f = await frozenSourceFixture([candidate("late", 20n)])

    await expect(f.source.recoverRemaining()).rejects.toBeInstanceOf(ApprovalNeededError)

    expect(f.held.proven).toEqual([])
    expect(f.saved.size).toBe(0)
    expect(f.chain.sent).toEqual([])
  })
})

describe("counting what the source holds", () => {
  it("counts every refundable fund and waiting deposit", async () => {
    const f = await frozenSourceFixture([candidate("a", 20n), candidate("dust", 1n)])
    f.held.waiting = 7n

    expect(await f.source.holdings()).toBe(28n)
  })
})
