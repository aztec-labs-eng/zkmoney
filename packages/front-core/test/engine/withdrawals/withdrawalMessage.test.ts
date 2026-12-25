/**
 * What compiles as a message's facts: the builder takes them only as its `message`, and a patch
 * takes none, nor the burn's transaction or amount, which they follow.
 */
import { describe, it } from "vitest"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../../src/engine/withdrawals/withdrawalRecord"
import type { WithdrawalPatch } from "../../../src/engine/withdrawals/withdrawalTransition"

const ID = `0x${"1d".repeat(32)}` as const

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
const seeded = withdrawalRecord(burn, { withdrawalId: ID, finalizationRequest: "0xfeed" })

describe("withdrawalRecord", () => {
  it("compiles a message's facts only as its `message`", () => {
    withdrawalRecord(burn, { withdrawalId: ID })
    // @ts-expect-error a whole record holds its message's facts
    withdrawalRecord(seeded)
    // @ts-expect-error so does a spread of one
    withdrawalRecord({ ...seeded })
    // @ts-expect-error a cast does not carry a fact past the burn's fields
    withdrawalRecord({ ...burn, withdrawalId: ID } as WithdrawalBurnFields)
  })
})

describe("WithdrawalPatch", () => {
  it("compiles with none of a message's facts, nor what they follow", () => {
    const { phase, messages } = seeded
    const patches: WithdrawalPatch[] = [
      { phase, amount: "2" },
      // @ts-expect-error the ID a message is bound to
      { phase, withdrawalId: ID },
      // @ts-expect-error a message list
      { phase, messages },
      // @ts-expect-error the burn's amount, which its message takes
      { phase, rawAmount: "2" },
      // @ts-expect-error the burn's transaction, which its message's ID derives from
      { phase, l2TxHash: ID },
    ]
    void patches
  })
})
