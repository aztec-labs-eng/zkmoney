import { describe, expect, it, vi } from "vitest"
import type { WithdrawalRecord } from "../../../src/backend/bridge/types"
import type { DepositRecord } from "../../../src/backend/deposits/DepositStore"

vi.mock("../../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://l1.example/tx/${hash}`,
  l2ExplorerTxEffectsBase: () => "https://l2.example/tx/",
}))

import { buildBridgeTxDetailDTO } from "../../../src/backend/bridge/txDetail"

const baseDeposit: DepositRecord = {
  depositAddress: "0x0000000000000000000000000000000000000001",
  l1TxHash: "0x1111111111111111111111111111111111111111111111111111111111111111",
  l1ChainId: 11155111,
  amount: "200.00",
  tokenSymbol: "USDC",
  walletAddress: "0x0000000000000000000000000000000000000002",
  walletName: "Rainbow",
  walletProvider: "rainbow",
  phase: "sweeping",
  startTime: Date.UTC(2026, 1, 15, 11, 15),
}

const baseWithdrawal: WithdrawalRecord = {
  localId: "withdrawal-1",
  l2TxHash: "0x4444444444444444444444444444444444444444444444444444444444444444",
  blockNumber: 123,
  recipient: "0x0000000000000000000000000000000000000003",
  recipientAlias: "Rainbow",
  recipientProvenance: "deposit-attested",
  amount: "125.00",
  rawAmount: "125000000",
  tokenSymbol: "USDC",
  phase: "awaiting_proven",
  startTime: Date.UTC(2026, 1, 15, 11, 15),
  walletProvider: "rainbow",
}

describe("buildBridgeTxDetailDTO", () => {
  it("keeps deposit phase information in transaction detail", () => {
    const detail = buildBridgeTxDetailDTO({ kind: "deposit", record: baseDeposit })

    expect(detail.state.kind).toBe("pending")
    expect(detail.infoRows).toEqual(
      expect.arrayContaining([
        { label: "Status", value: "Sweeping" },
        { label: "Provider", value: "Rainbow", opensExplorer: true },
      ]),
    )
    expect(detail.steps).toEqual(
      expect.arrayContaining([
        { label: "L1 confirmed", status: "done", trailing: undefined },
        { label: "Swept", status: "active", trailing: undefined },
      ]),
    )
  })

  it("shows completed deposit details and explorer action", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "deposit",
      record: {
        ...baseDeposit,
        phase: "done",
        sweepTxHash: "0x2222222222222222222222222222222222222222222222222222222222222222",
        claimTxHash: "0x3333333333333333333333333333333333333333333333333333333333333333",
        endTime: Date.UTC(2026, 1, 15, 11, 20),
      },
    })

    expect(detail.state).toEqual({ kind: "completed" })
    expect(detail.infoRows).toEqual(
      expect.arrayContaining([{ label: "Status", value: "Completed" }]),
    )
    expect(detail.steps?.every((step) => step.status === "done")).toBe(true)
    expect(detail.bottomAction).toBe("viewOnEtherscan")
  })

  it("falls back to zero progress for unknown withdrawal phases", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "withdrawal",
      record: {
        ...baseWithdrawal,
        phase: "legacy_phase" as WithdrawalRecord["phase"],
      },
    })

    expect(detail.state.kind).toBe("pending")
    if (detail.state.kind !== "pending") {
      throw new Error("expected pending withdrawal detail")
    }
    expect(Number.isFinite(detail.state.progress)).toBe(true)
    expect(detail.state.progress).toBe(0)
    expect(detail.steps).toEqual(
      expect.arrayContaining([
        { label: "L2 submitted", status: "active", trailing: undefined },
      ]),
    )
  })
})
