import { describe, expect, it, vi } from "vitest"
import type { DepositRecord } from "../../src/backend/deposits/DepositStore"

vi.mock("../../src/utils/explorer", () => ({
  l1ExplorerTxBase: () => "https://l1.example/tx/",
  l2ExplorerTxEffectsBase: () => "https://l2.example/tx/",
}))

import { depositRecordToTransaction } from "../../src/utils/deposit/depositFlowHelpers"

const baseDeposit: DepositRecord = {
  depositAddress: "0x0000000000000000000000000000000000000001",
  l1TxHash: "0x1111111111111111111111111111111111111111111111111111111111111111",
  l1ChainId: 11155111,
  amount: "200.00",
  tokenSymbol: "USDC",
  walletAddress: "0x0000000000000000000000000000000000000002",
  phase: "detecting",
  startTime: Date.UTC(2026, 1, 15, 11, 15),
}

describe("depositRecordToTransaction", () => {
  it("keeps in-flight deposits compact for the wallet-history bubble", () => {
    const tx = depositRecordToTransaction(baseDeposit)

    expect(tx).toMatchObject({
      id: baseDeposit.depositAddress,
      type: "deposit",
      amount: "$200.00",
      status: "pending",
      bridgePhase: "detecting",
    })
    expect(tx.progress).toBeUndefined()
  })

  it("marks completed deposits without adding inline progress", () => {
    const tx = depositRecordToTransaction({
      ...baseDeposit,
      phase: "done",
      endTime: Date.UTC(2026, 1, 15, 11, 20),
    })

    expect(tx.status).toBe("confirmed")
    expect(tx.bridgePhase).toBe("done")
    expect(tx.progress).toBeUndefined()
  })
})
