import type { Hex } from "viem"
import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  isDemotable,
  withdrawalTransition,
  type WithdrawalEvent,
} from "../../../src/engine/withdrawals/withdrawalTransition"

const HASH = `0x${"ab".repeat(32)}` as const
const NOW = 9_000
/** A batch's release request. */
const RELAY = {
  requestId: `0x${"01".repeat(32)}`,
  deadline: 1_700_000_000,
  attempt: 1,
  operationId: "batch1",
} as const
/** The request the burn's own tx made. */
const OWN_RELAY = {
  requestId: `0x${"02".repeat(32)}`,
  deadline: 1_600_000_000,
  attempt: 0,
} as const

const base = {
  localId: "w1",
  recipient: "0x0000000000000000000000000000000000000001",
  recipientProvenance: "saved-recipient",
  amount: "1",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  startTime: 1_000,
} as const

const states: Record<string, Partial<WithdrawalRecord>> = {
  "submitting": { phase: "submitting" },
  "submitting+hash": { phase: "submitting", l2TxHash: HASH },
  "l2_mined": { phase: "l2_mined", l2TxHash: HASH },
  "awaiting_proven": { phase: "awaiting_proven", l2TxHash: HASH, endTime: 5 },
  "finalizing_l1": { phase: "finalizing_l1", l2TxHash: HASH },
  "finalizing_l1+release": { phase: "finalizing_l1", l2TxHash: HASH, finalizeTxHash: "0xf" },
  "bridging": { phase: "bridging", l2TxHash: HASH },
  "done": { phase: "done", l2TxHash: HASH, endTime: 7 },
  "recovered": { phase: "recovered", l2TxHash: HASH, endTime: 7 },
  "failed": { phase: "failed", failure: { code: "withdrawal.failed" }, endTime: 7 },
  "dropped": { phase: "failed", l2TxHash: HASH, droppedBurn: true, reorgEpoch: 1, endTime: 7 },
  "demoted@1": { phase: "l2_mined", l2TxHash: HASH, reorgEpoch: 1 },
}

const record = (state: string) => ({ ...base, ...states[state] } as WithdrawalRecord)

const events: Record<string, WithdrawalEvent> = {
  "patch done": { type: "patch", fields: { phase: "done" } },
  "patch done@1": { type: "patch", fields: { phase: "done", reorgEpoch: 1 } },
  "patch recovered": { type: "patch", fields: { phase: "recovered" } },
  "unspent": { type: "unspent" },
  "demoted": { type: "demoted" },
  "demoted dropped": { type: "demoted", droppedBurn: true },
  "revived": { type: "revived" },
  "burnDropped": { type: "burnDropped", at: 50 },
  "interrupted": { type: "interrupted" },
  "relaySent": { type: "relaySent", relay: RELAY, replaces: undefined },
}

// `phase epoch endTime`, or "-" when the record is left as it is.
const table: Record<string, Record<string, string>> = {
  "submitting": {
    "patch done": `done 0 ${NOW}`,
    "patch done@1": `done 1 ${NOW}`,
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "-",
    "burnDropped": "-",
    "interrupted": `failed 0 ${NOW}`,
    "patch recovered": `recovered 0 ${NOW}`,
    "relaySent": "-",
  },
  "submitting+hash": {
    "patch done": `done 0 ${NOW}`,
    "patch done@1": `done 1 ${NOW}`,
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "-",
    "burnDropped": "-",
    "interrupted": "-",
    "patch recovered": `recovered 0 ${NOW}`,
    "relaySent": "-",
  },
  "l2_mined": {
    "patch done": `done 0 ${NOW}`,
    "patch done@1": `done 1 ${NOW}`,
    "unspent": "-",
    "demoted": "l2_mined 1 -",
    "demoted dropped": `failed 1 ${NOW}`,
    "revived": "-",
    "burnDropped": "l2_mined 0 -",
    "interrupted": "-",
    "patch recovered": `recovered 0 ${NOW}`,
    "relaySent": "-",
  },
  "awaiting_proven": {
    "patch done": "done 0 5",
    "patch done@1": "done 1 5",
    "unspent": "-",
    "demoted": "l2_mined 1 -",
    "demoted dropped": `failed 1 ${NOW}`,
    "revived": "-",
    "burnDropped": "awaiting_proven 0 5",
    "interrupted": "-",
    "patch recovered": "recovered 0 5",
    "relaySent": "-",
  },
  "finalizing_l1": {
    "patch done": `done 0 ${NOW}`,
    "patch done@1": `done 1 ${NOW}`,
    "unspent": "finalizing_l1 0 -",
    "demoted": "awaiting_proven 1 -",
    "demoted dropped": `failed 1 ${NOW}`,
    "revived": "-",
    "burnDropped": "finalizing_l1 0 -",
    "interrupted": "-",
    "patch recovered": `recovered 0 ${NOW}`,
    "relaySent": "finalizing_l1 0 -",
  },
  "finalizing_l1+release": {
    "patch done": `done 0 ${NOW}`,
    "patch done@1": `done 1 ${NOW}`,
    "unspent": "finalizing_l1 0 -",
    "demoted": "awaiting_proven 1 -",
    "demoted dropped": `failed 1 ${NOW}`,
    "revived": "-",
    "burnDropped": "finalizing_l1 0 -",
    "interrupted": "-",
    "patch recovered": `recovered 0 ${NOW}`,
    "relaySent": "-",
  },
  "bridging": {
    "patch done": `done 0 ${NOW}`,
    "patch done@1": `done 1 ${NOW}`,
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "-",
    "burnDropped": "-",
    "interrupted": "-",
    "patch recovered": `recovered 0 ${NOW}`,
    "relaySent": "-",
  },
  "done": {
    "patch done": "done 0 7",
    "patch done@1": "done 1 7",
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "-",
    "burnDropped": "-",
    "interrupted": "-",
    "patch recovered": "-",
    "relaySent": "-",
  },
  "recovered": {
    "patch done": "-",
    "patch done@1": "-",
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "-",
    "burnDropped": "-",
    "interrupted": "-",
    "patch recovered": "recovered 0 7",
    "relaySent": "-",
  },
  "failed": {
    "patch done": "done 0 7",
    "patch done@1": "done 1 7",
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "-",
    "burnDropped": "-",
    "interrupted": "-",
    "patch recovered": "recovered 0 7",
    "relaySent": "-",
  },
  "dropped": {
    "patch done": "-",
    "patch done@1": "done 1 7",
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "l2_mined 2 -",
    "burnDropped": "-",
    "interrupted": "-",
    "patch recovered": "-",
    "relaySent": "-",
  },
  "demoted@1": {
    "patch done": "-",
    "patch done@1": `done 1 ${NOW}`,
    "unspent": "-",
    "demoted": "l2_mined 2 -",
    "demoted dropped": `failed 2 ${NOW}`,
    "revived": "-",
    "burnDropped": "l2_mined 1 -",
    "interrupted": "-",
    "patch recovered": "-",
    "relaySent": "-",
  },
}

const outcome = (next: WithdrawalRecord | undefined) =>
  next ? `${next.phase} ${next.reorgEpoch ?? 0} ${next.endTime ?? "-"}` : "-"

describe("withdrawalTransition: every event against every state", () => {
  for (const [state, row] of Object.entries(table)) {
    for (const [name, expected] of Object.entries(row)) {
      it(`${state} + ${name} → ${expected}`, () => {
        expect(outcome(withdrawalTransition(record(state), events[name], NOW))).toBe(expected)
      })
    }
  }
})

describe("withdrawalTransition: what each event writes", () => {
  it("a patch keeps the localId and merges its fields", () => {
    const next = withdrawalTransition(
      record("l2_mined"),
      { type: "patch", fields: { phase: "l2_mined", localId: "other", withdrawalId: "0x1" } },
      NOW,
    )
    expect(next).toMatchObject({ localId: "w1", withdrawalId: "0x1" })
  })

  it("mined stamps the burn data, keeps known figures and the first mined time", () => {
    const seeded = { ...record("submitting"), rawAmount: "10", relayerTip: "1", minedAt: 3 }
    expect(
      withdrawalTransition(seeded, { type: "mined", l2TxHash: HASH, blockNumber: 4 }, NOW),
    ).toMatchObject({
      phase: "l2_mined",
      l2TxHash: HASH,
      blockNumber: 4,
      rawAmount: "10",
      relayerTip: "1",
      minedAt: 3,
    })
    const fresh = withdrawalTransition(
      record("submitting"),
      { type: "mined", l2TxHash: HASH, blockNumber: 4, rawAmount: "9" },
      NOW,
    )
    expect(fresh).toMatchObject({ rawAmount: "9", minedAt: NOW })
  })

  it("mined refuses a hash that is not 32 bytes of hex", () => {
    expect(() =>
      withdrawalTransition(
        record("submitting"),
        { type: "mined", l2TxHash: "0x12", blockNumber: 1 },
        NOW,
      ),
    ).toThrow(/32-byte/)
  })

  it("unspent stamps the first read once, and not a read from another epoch", () => {
    const stamped = withdrawalTransition(record("finalizing_l1"), { type: "unspent" }, NOW)
    expect(stamped?.unspentAt).toBe(NOW)
    expect(withdrawalTransition(stamped!, { type: "unspent" }, NOW + 1)).toBeUndefined()
    const reorged = { ...record("finalizing_l1"), reorgEpoch: 1 }
    expect(withdrawalTransition(reorged, { type: "unspent", reorgEpoch: 0 }, NOW)).toBeUndefined()
    expect(withdrawalTransition(reorged, { type: "unspent", reorgEpoch: 1 }, NOW)?.unspentAt).toBe(
      NOW,
    )
  })

  it("relaySent takes the place of the request its writer read, whatever its attempt", () => {
    const requested = { ...record("finalizing_l1"), relay: OWN_RELAY }
    const replacing = (replaces: Hex | undefined, attempt = 1): WithdrawalEvent => ({
      type: "relaySent",
      relay: { ...RELAY, attempt },
      replaces,
    })
    const sent = withdrawalTransition(requested, replacing(OWN_RELAY.requestId), NOW)
    expect(sent?.relay).toEqual(RELAY)
    // The batch failed, so its request is made again as the same attempt.
    const next = { ...RELAY, requestId: `0x${"03".repeat(32)}`, operationId: "batch2" } as const
    const again = { type: "relaySent", relay: next, replaces: RELAY.requestId } as const
    expect(withdrawalTransition(sent!, again, NOW)?.relay).toEqual(next)
    // A writer that read an earlier request, or none, is stale, even with a later attempt.
    expect(withdrawalTransition(sent!, replacing(OWN_RELAY.requestId, 2), NOW)).toBeUndefined()
    expect(withdrawalTransition(sent!, replacing(undefined, 2), NOW)).toBeUndefined()
    // So is one that read a request the record does not hold.
    expect(
      withdrawalTransition(record("finalizing_l1"), replacing(OWN_RELAY.requestId), NOW),
    ).toBeUndefined()
  })

  it.each([
    ["release", { finalizeTxHash: "0xf" }],
    ["recovery", { recoveryTxHash: "0xf" }],
  ] as const)("relaySent is refused once the user's own %s is sent", (_, own) => {
    const proven = { ...record("finalizing_l1"), relay: OWN_RELAY }
    const event = { ...events.relaySent, replaces: OWN_RELAY.requestId } as WithdrawalEvent
    expect(withdrawalTransition(proven, event, NOW)?.relay).toEqual(RELAY)
    expect(withdrawalTransition({ ...proven, ...own }, event, NOW)).toBeUndefined()
  })

  it("relaySent is refused from an epoch a reorg has left", () => {
    const reorged = { ...record("finalizing_l1"), reorgEpoch: 1 }
    const sentAt = (reorgEpoch: number): WithdrawalEvent => ({
      type: "relaySent",
      relay: RELAY,
      replaces: undefined,
      reorgEpoch,
    })
    expect(withdrawalTransition(reorged, sentAt(0), NOW)).toBeUndefined()
    expect(withdrawalTransition(reorged, sentAt(1), NOW)?.relay).toEqual(RELAY)
  })

  it("a demote drops the finalization hash and the unspent read, keeps the request, and re-dates the phase", () => {
    const read = { ...record("finalizing_l1+release"), unspentAt: 8, relay: RELAY }
    expect(withdrawalTransition(read, { type: "demoted" }, NOW)).toMatchObject({
      relay: RELAY,
      finalizeTxHash: undefined,
      unspentAt: undefined,
      phaseEnteredAt: NOW,
    })
    expect(
      withdrawalTransition(record("l2_mined"), { type: "demoted", droppedBurn: true }, NOW),
    ).toMatchObject({ droppedBurn: true, failure: { code: "withdrawal.reorged" } })
    expect(withdrawalTransition(read, { type: "demoted", droppedBurn: true }, NOW)).toMatchObject({
      unspentAt: undefined,
    })
  })

  it("a revive clears the failure", () => {
    const revived = withdrawalTransition(
      { ...record("dropped"), burnDroppedAt: 2, unspentAt: 8 },
      { type: "revived" },
      NOW,
    )
    expect(revived).toMatchObject({
      failure: undefined,
      droppedBurn: undefined,
      burnDroppedAt: undefined,
      unspentAt: undefined,
    })
  })

  it("burnDropped keeps the first time, and clears in any phase", () => {
    const at = withdrawalTransition(record("l2_mined"), { type: "burnDropped", at: 50 }, NOW)!
    expect(at.burnDroppedAt).toBe(50)
    expect(withdrawalTransition(at, { type: "burnDropped", at: 60 }, NOW)).toBeUndefined()
    const done = { ...record("done"), burnDroppedAt: 50 }
    expect(
      withdrawalTransition(done, { type: "burnDropped", at: undefined }, NOW)?.burnDroppedAt,
    ).toBeUndefined()
    expect(
      withdrawalTransition(record("done"), { type: "burnDropped", at: undefined }, NOW),
    ).toBeUndefined()
  })

  it("interrupted fails the record as interrupted", () => {
    expect(
      withdrawalTransition(record("submitting"), { type: "interrupted" }, NOW)?.failure,
    ).toEqual({ code: "withdrawal.interrupted" })
  })

  it("executorMigrated stamps a version 1 record once", () => {
    const v1 = {
      ...record("done"),
      deployment: { portal: "0xp", l2Token: "0xt" },
    } as WithdrawalRecord
    const burn = { executor: "0xe" as const, withdrawalFee: 5n }
    const next = withdrawalTransition(v1, { type: "executorMigrated", burn }, NOW)!
    expect(next).toMatchObject({ version: 2, deployment: { executor: "0xe" }, withdrawalFee: "5" })
    expect(withdrawalTransition(next, { type: "executorMigrated", burn }, NOW)).toBeUndefined()
    expect(withdrawalTransition(v1, { type: "executorMigrated" }, NOW)).toBeUndefined()
    const named = { ...v1, withdrawalFee: "3" }
    expect(
      withdrawalTransition(named, { type: "executorMigrated", burn }, NOW)?.withdrawalFee,
    ).toBe("3")
    const undeployed = { ...record("done") }
    expect(withdrawalTransition(undeployed, { type: "executorMigrated" }, NOW)?.version).toBe(2)
  })

  it("only a mined, unreleased, unfailed record is demotable", () => {
    expect(
      ["l2_mined", "awaiting_proven", "finalizing_l1"].every((p) => isDemotable(p as never)),
    ).toBe(true)
    expect(
      ["submitting", "bridging", "recovered", "done", "failed"].some((p) =>
        isDemotable(p as never),
      ),
    ).toBe(false)
  })
})
