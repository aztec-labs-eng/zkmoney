import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  isDemotable,
  withdrawalTransition,
  type WithdrawalEvent,
} from "../../../src/engine/withdrawals/withdrawalTransition"

const HASH = `0x${"ab".repeat(32)}` as const
const NOW = 9_000
/** A release request, as the tx that makes it names it. */
const RELAY = { requestId: `0x${"01".repeat(32)}`, deadline: 1_700_000_000, attempt: 1 } as const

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
  "finalizing_l1": { phase: "finalizing_l1", l2TxHash: HASH, finalizeTxHash: "0xf" },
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
  "relaySent": { type: "relaySent", txHash: "0xa1", relay: RELAY },
  "relaySettled": { type: "relaySettled", txHash: "0xa1", landed: true },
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
    "relaySettled": "-",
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
    "relaySettled": "-",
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
    "relaySettled": "-",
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
    "relaySettled": "-",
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
    "relaySettled": "-",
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
    "relaySettled": "-",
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
    "relaySettled": "-",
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
    "relaySettled": "-",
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
    "relaySettled": "-",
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
    "relaySettled": "-",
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
    "relaySettled": "-",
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

  it("relaySent saves a request in flight, and only one, later than the record's own", () => {
    const proven = { ...record("finalizing_l1"), relay: { ...RELAY, attempt: 0 } }
    const sent = withdrawalTransition(proven, events.relaySent, NOW)
    expect(sent).toMatchObject({
      relay: { ...RELAY, attempt: 0 },
      sentRelay: { ...RELAY, txHash: "0xa1" },
    })
    // One batch is in flight at a time.
    expect(withdrawalTransition(sent!, events.relaySent, NOW)).toBeUndefined()
    // A request no later than the record's own is a stale writer's.
    const ahead = { ...proven, relay: RELAY }
    expect(withdrawalTransition(ahead, events.relaySent, NOW)).toBeUndefined()
    // A burn with no request on record takes its first.
    const first = { type: "relaySent", txHash: "0xa1", relay: { ...RELAY, attempt: 0 } } as const
    expect(withdrawalTransition(record("finalizing_l1"), first, NOW)?.sentRelay?.attempt).toBe(0)
  })

  it("relaySent is refused from an epoch a reorg has left", () => {
    const reorged = { ...record("finalizing_l1"), reorgEpoch: 1 }
    const sentAt = (reorgEpoch: number): WithdrawalEvent => ({
      type: "relaySent",
      txHash: "0xa1",
      relay: RELAY,
      reorgEpoch,
    })
    expect(withdrawalTransition(reorged, sentAt(0), NOW)).toBeUndefined()
    expect(withdrawalTransition(reorged, sentAt(1), NOW)?.sentRelay).toBeDefined()
  })

  it("relaySettled makes a landed request the record's, and a dropped one leaves it as it was", () => {
    const before = { ...RELAY, attempt: 0, requestId: `0x${"02".repeat(32)}` } as const
    const sent = {
      ...record("finalizing_l1"),
      relay: before,
      sentRelay: { ...RELAY, txHash: "0xa1" },
    }
    const landed = withdrawalTransition(sent, events.relaySettled, NOW)
    expect(landed?.relay).toEqual(RELAY)
    expect(landed?.sentRelay).toBeUndefined()
    const dropped = withdrawalTransition(
      sent,
      { type: "relaySettled", txHash: "0xa1", landed: false },
      NOW,
    )
    expect(dropped?.relay).toEqual(before)
    expect(dropped?.sentRelay).toBeUndefined()
    // Another tx's end says nothing about the one in flight.
    expect(
      withdrawalTransition(sent, { type: "relaySettled", txHash: "0xb2", landed: true }, NOW),
    ).toBeUndefined()
  })

  it.each([
    ["a reorg has since demoted", "awaiting_proven"],
    ["an earlier request has since released", "done"],
  ] as const)("relaySettled settles a request whose burn %s", (_, phase) => {
    const sent = { ...record(phase), sentRelay: { ...RELAY, txHash: "0xa1" } }
    const settled = withdrawalTransition(sent, events.relaySettled, NOW)
    expect(settled).toMatchObject({ phase, relay: RELAY })
    expect(settled?.sentRelay).toBeUndefined()
  })

  it("a demote drops the finalization hash and the unspent read, and re-dates the phase", () => {
    const read = { ...record("finalizing_l1"), unspentAt: 8 }
    expect(withdrawalTransition(read, { type: "demoted" }, NOW)).toMatchObject({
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
