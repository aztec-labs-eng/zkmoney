/**
 * A withdrawal's message through the record's Transition: two writers that started from the same
 * record, such as the tracker and a release the user sends, must not undo each other's facts.
 */
import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  withdrawalMessage,
  withdrawalMessageFields,
} from "../../../src/engine/withdrawals/withdrawalMessage"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../../src/engine/withdrawals/withdrawalRecord"
import { withdrawalTransition } from "../../../src/engine/withdrawals/withdrawalTransition"

const ID = `0x${"1d".repeat(32)}` as const
const REQUEST = "0xfeed"
const SENT = `0x${"5e".repeat(32)}` as const
const RELEASE = `0x${"4e".repeat(32)}` as const

const burn: WithdrawalBurnFields = {
  localId: "w1",
  phase: "finalizing_l1",
  recipient: "0x0000000000000000000000000000000000000001",
  recipientProvenance: "saved-recipient",
  amount: "1",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  startTime: 1_000,
}
const seeded = withdrawalRecord(burn, { withdrawalId: ID, finalizationRequest: REQUEST })

const write = (record: WithdrawalRecord, changes: Parameters<typeof withdrawalMessageFields>[0]) =>
  withdrawalTransition(
    record,
    { type: "patch", fields: { phase: record.phase, ...withdrawalMessageFields(changes) } },
    2_000,
  )!

describe("withdrawalMessage", () => {
  it("reads back every fact written, whichever write brought it", () => {
    const sent = write(seeded, { finalizeTxHash: SENT })
    const released = write(sent, { l1TxHash: RELEASE, receivedAmount: "9" })

    expect(withdrawalMessage(released)).toEqual({
      withdrawalId: ID,
      finalizationRequest: REQUEST,
      finalizeTxHash: SENT,
      l1TxHash: RELEASE,
      receivedAmount: "9",
    })
  })

  it("keeps a fact through a patch that spreads the record as it was before it", () => {
    const sent = write(seeded, { finalizeTxHash: SENT })
    const patched = withdrawalTransition(sent, { type: "patch", fields: { ...seeded } }, 2_000)!

    expect(withdrawalMessage(patched)).toEqual(withdrawalMessage(sent))
  })

  it("clears only the fact a write sets to undefined", () => {
    const cleared = write(write(seeded, { finalizeTxHash: SENT }), { finalizeTxHash: undefined })

    expect(withdrawalMessage(cleared)).toEqual(withdrawalMessage(seeded))
  })
})
