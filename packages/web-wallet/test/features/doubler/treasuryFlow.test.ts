import { describe, expect, it } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { DoublerClient } from "@obsidion/sdk"
import type { SessionDoubler } from "../../../src/features/doubler/doublerReads"
import { openTreasuryFlow } from "../../../src/features/doubler/TreasurySection/treasuryFlow"
import { operationRecord, testSession } from "../../support/operations"

const TX = `0x${"ef".repeat(32)}`

function flowWithdrawing(withdrawTreasury: DoublerClient["withdrawTreasury"]) {
  const session = testSession()
  const client = { withdrawTreasury } as DoublerClient
  const read = session.doubler.snapshot("fragment")
  // The flow reads the game again after a withdrawal; these tests read no chain.
  const snapshot: SessionDoubler["snapshot"] = () => ({ ...read, refresh: () => undefined })
  return openTreasuryFlow(
    {
      operations: session.operations,
      page: session.page,
      doubler: { ...session.doubler, client: async () => client, snapshot },
    },
    "fragment",
  )
}

describe("openTreasuryFlow", () => {
  it("withdraws the amount as an operation, and closes the sheet", async () => {
    const asked: bigint[] = []
    let operationId: string | undefined
    const flow = flowWithdrawing(async (amount, options) => {
      asked.push(amount)
      operationId = options?.operationId
      await options?.onTxHash?.(TX, { expiresAtMs: 0 })
      return TX
    })
    flow.openSheet()
    await flow.withdraw(500n)
    expect(asked).toEqual([500n])
    expect(flow.state.get()).toEqual({ sheet: false, withdrawing: false })
    expect(operationRecord(operationId)).toMatchObject({ flow: "doubler-withdraw", txHash: TX })
  })

  it("keeps the sheet with the refusal's code", async () => {
    const flow = flowWithdrawing(() => Promise.reject(new WalletError("doubler.overTreasury")))
    flow.openSheet()
    await flow.withdraw(5_000n)
    expect(flow.state.get()).toEqual({
      sheet: true,
      withdrawing: false,
      error: "doubler.overTreasury",
    })
  })

  it("does not withdraw twice while a withdrawal runs", async () => {
    let calls = 0
    const flow = flowWithdrawing(async () => {
      calls++
      return TX
    })
    flow.openSheet()
    await Promise.all([flow.withdraw(1n), flow.withdraw(1n)])
    expect(calls).toBe(1)
  })
})
