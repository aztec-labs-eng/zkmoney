import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import type { WithdrawalMessageFacts } from "../../../src/engine/withdrawals/withdrawalMessage"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../../src/engine/withdrawals/withdrawalRecord"
import {
  withdrawalTransition,
  type WithdrawalEvent,
} from "../../../src/engine/withdrawals/withdrawalTransition"

const HASH = `0x${"ab".repeat(32)}` as const
const ID = `0x${"1d".repeat(32)}` as const
const NOW = 9_000

const base = {
  localId: "w1",
  recipient: "0x0000000000000000000000000000000000000001",
  recipientProvenance: "saved-recipient",
  amount: "1",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  startTime: 1_000,
} as const

const states: Record<string, Partial<WithdrawalBurnFields>> = {
  "submitting": { phase: "submitting" },
  "submitting+hash": { phase: "submitting", l2TxHash: HASH },
  "l2_mined": { phase: "l2_mined", l2TxHash: HASH },
  "awaiting_proven": { phase: "awaiting_proven", l2TxHash: HASH, endTime: 5 },
  "finalizing_l1": { phase: "finalizing_l1", l2TxHash: HASH },
  "released": { phase: "finalizing_l1", l2TxHash: HASH },
  "swapping": { phase: "swapping", l2TxHash: HASH },
  "done": { phase: "done", l2TxHash: HASH, endTime: 7 },
  "recovered": { phase: "recovered", l2TxHash: HASH, endTime: 7 },
  "failed": { phase: "failed", failure: { code: "withdrawal.failed" }, endTime: 7 },
  "dropped": { phase: "failed", l2TxHash: HASH, droppedBurn: true, reorgEpoch: 1, endTime: 7 },
  "demoted@1": { phase: "l2_mined", l2TxHash: HASH, reorgEpoch: 1 },
}

/** What a state's record knows of its message beside its ID. */
const messages: Record<string, WithdrawalMessageFacts> = {
  finalizing_l1: { finalizeTxHash: "0xf" },
}

const record = (state: string): WithdrawalRecord => {
  const built = withdrawalRecord({ ...base, ...states[state] } as WithdrawalBurnFields, {
    withdrawalId: ID,
    ...messages[state],
  })
  return state === "released"
    ? { ...built, messages: built.messages.map((m) => ({ ...m, released: true })) }
    : built
}

const events: Record<string, WithdrawalEvent> = {
  "patch done": { type: "patch", fields: { phase: "done" } },
  "patch done@1": { type: "patch", fields: { phase: "done", reorgEpoch: 1 } },
  "patch recovered": { type: "patch", fields: { phase: "recovered" } },
  "settled": {
    type: "settled",
    spent: [{ withdrawalId: ID, outcome: { kind: "unknown" } }],
    fields: { phase: "done" },
    l2TxHash: HASH,
    reorgEpoch: undefined,
  },
  "unspent": { type: "unspent" },
  "demoted": { type: "demoted" },
  "demoted dropped": { type: "demoted", droppedBurn: true },
  "revived": { type: "revived" },
  "burnDropped": { type: "burnDropped", at: 50 },
  "interrupted": { type: "interrupted" },
}

// `phase epoch endTime`, or "-" when the record is left as it is.
const table: Record<string, Record<string, string>> = {
  "submitting": {
    "patch done": "-",
    "patch done@1": "-",
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "-",
    "burnDropped": "-",
    "interrupted": `failed 0 ${NOW}`,
    "patch recovered": "-",
    "settled": "-",
  },
  "submitting+hash": {
    "patch done": "-",
    "patch done@1": "-",
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "-",
    "burnDropped": "-",
    "interrupted": "-",
    "patch recovered": "-",
    "settled": "-",
  },
  "l2_mined": {
    "patch done": "-",
    "patch done@1": "-",
    "unspent": "-",
    "demoted": "l2_mined 1 -",
    "demoted dropped": `failed 1 ${NOW}`,
    "revived": "-",
    "burnDropped": "l2_mined 0 -",
    "interrupted": "-",
    "patch recovered": "-",
    "settled": "-",
  },
  "awaiting_proven": {
    "patch done": "-",
    "patch done@1": "-",
    "unspent": "-",
    "demoted": "l2_mined 1 -",
    "demoted dropped": `failed 1 ${NOW}`,
    "revived": "-",
    "burnDropped": "awaiting_proven 0 5",
    "interrupted": "-",
    "patch recovered": "-",
    "settled": "-",
  },
  "finalizing_l1": {
    "patch done": "-",
    "patch done@1": "-",
    "unspent": "finalizing_l1 0 -",
    "demoted": "awaiting_proven 1 -",
    "demoted dropped": `failed 1 ${NOW}`,
    "revived": "-",
    "burnDropped": "finalizing_l1 0 -",
    "interrupted": "-",
    "patch recovered": "-",
    "settled": "-",
  },
  "released": {
    "patch done": "-",
    "patch done@1": "-",
    "unspent": "finalizing_l1 0 -",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "-",
    "burnDropped": "-",
    "interrupted": "-",
    "patch recovered": `recovered 0 ${NOW}`,
    "settled": `done 0 ${NOW}`,
  },
  "swapping": {
    "patch done": `done 0 ${NOW}`,
    "patch done@1": `done 1 ${NOW}`,
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "-",
    "burnDropped": "-",
    "interrupted": "-",
    "patch recovered": `recovered 0 ${NOW}`,
    "settled": "-",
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
    "settled": "-",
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
    "settled": "-",
  },
  "failed": {
    "patch done": "-",
    "patch done@1": "-",
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "-",
    "burnDropped": "-",
    "interrupted": "-",
    "patch recovered": "-",
    "settled": "-",
  },
  "dropped": {
    "patch done": "-",
    "patch done@1": "-",
    "unspent": "-",
    "demoted": "-",
    "demoted dropped": "-",
    "revived": "l2_mined 2 -",
    "burnDropped": "-",
    "interrupted": "-",
    "patch recovered": "-",
    "settled": "-",
  },
  "demoted@1": {
    "patch done": "-",
    "patch done@1": "-",
    "unspent": "-",
    "demoted": "l2_mined 2 -",
    "demoted dropped": `failed 2 ${NOW}`,
    "revived": "-",
    "burnDropped": "l2_mined 1 -",
    "interrupted": "-",
    "patch recovered": "-",
    "settled": "-",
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
      { type: "patch", fields: { phase: "l2_mined", localId: "other", relayerTip: "9" } },
      NOW,
    )
    expect(next).toMatchObject({ localId: "w1", relayerTip: "9" })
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
      { type: "mined", l2TxHash: HASH, blockNumber: 4, rawAmount: "9", relayerTip: "2" },
      NOW,
    )
    expect(fresh).toMatchObject({ rawAmount: "9", relayerTip: "2", minedAt: NOW })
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

  it("a demote drops the finalization hash and the unspent read, and re-dates the phase", () => {
    const read = { ...record("finalizing_l1"), unspentAt: 8 }
    expect(withdrawalTransition(read, { type: "demoted" }, NOW)).toMatchObject({
      messages: [{ manualRelease: undefined }],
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
})
