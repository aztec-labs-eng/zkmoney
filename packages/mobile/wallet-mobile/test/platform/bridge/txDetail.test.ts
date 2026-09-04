import { afterEach, describe, expect, it, vi } from "vitest"
import type { SIPADepositRecord, WithdrawalRecord } from "@obsidion/front-core"

vi.mock("../../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://l1.example/tx/${hash}`,
  l2ExplorerTxUrl: (hash: string) => `https://l2.example/tx/${hash}`,
}))

// `txDetail.ts` imports the real `isWithdrawalDelayed` — a front-core value that
// lives alongside the chain-watching tracker (which pulls the sdk). Stub it so
// the presenter's delayed sub-label branch toggles deterministically without
// dragging the tracker/sdk into this pure-presenter test.
const delayFlags = vi.hoisted(() => ({ delayed: false }))
vi.mock("@obsidion/front-core", async () => {
  // Pull the real (pure) derivation helper directly — importing the whole
  // module would drag in the sdk-backed tracker this test stubs out.
  const { depositAmounts } =
    await import("../../../../../front-core/src/core/services/deposits/depositAmounts")
  const { WITHDRAWAL_STEPS, withdrawalStepIndex } =
    await import("../../../../../front-core/src/core/services/bridge/withdrawalSteps")
  const { WITHDRAWAL_TERMINAL_PHASES } =
    await import("../../../../../front-core/src/core/services/bridge/types")
  return {
    isWithdrawalDelayed: () => delayFlags.delayed,
    depositAmounts,
    WITHDRAWAL_STEPS,
    WITHDRAWAL_TERMINAL_PHASES,
    withdrawalStepIndex,
  }
})

afterEach(() => {
  delayFlags.delayed = false
})

import { buildBridgeTxDetailDTO } from "../../../src/platform/bridge/txDetail"

const baseSipaDeposit: SIPADepositRecord = {
  sipaAddress: "0x0000000000000000000000000000000000000001",
  recipientL2Address: "0x" + "11".repeat(32),
  messageSecret: "0x" + "22".repeat(32),
  recipientHash: "0x" + "33".repeat(32),
  recoveryAddress: "0x0000000000000000000000000000000000000009",
  l1ChainId: 11155111,
  amount: "200.00",
  tokenSymbol: "DAI",
  walletAddress: "0x0000000000000000000000000000000000000002",
  walletName: "Rainbow",
  walletProvider: "rainbow",
  phase: "sweeping",
  startTime: Date.UTC(2026, 1, 15, 11, 15),
} as SIPADepositRecord

const baseWithdrawal: WithdrawalRecord = {
  localId: "withdrawal-1",
  l2TxHash: ("0x" + "44".repeat(32)) as `0x${string}`,
  blockNumber: 123,
  recipient: "0x0000000000000000000000000000000000000003",
  recipientAlias: "Rainbow",
  recipientProvenance: "deposit-attested",
  amount: "125.00",
  rawAmount: "125000000",
  tokenSymbol: "DAI",
  phase: "awaiting_proven",
  startTime: Date.UTC(2026, 1, 15, 11, 15),
  walletProvider: "rainbow",
}

describe("buildBridgeTxDetailDTO (SIPA — the only bridge source)", () => {
  it("keeps SIPA phase information in transaction detail", () => {
    const detail = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: baseSipaDeposit })

    expect(detail.state.kind).toBe("pending")
    expect(detail.infoRows).toEqual(
      expect.arrayContaining([{ label: "Status", value: "Sweeping" }]),
    )
    // The "Provider" row was removed from the deposit detail (it duplicated the
    // wallet name / "Account" row).
    expect(detail.infoRows?.some((r) => r.label === "Provider")).toBe(false)
    expect(detail.steps).toEqual(
      expect.arrayContaining([
        { label: "L1 confirmed", status: "done", trailing: undefined },
        { label: "Swept", status: "active", trailing: undefined },
      ]),
    )
  })

  it("shows completed deposit details and explorer action", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "sipaDeposit",
      record: {
        ...baseSipaDeposit,
        phase: "claimed",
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
    // The displayed tx is the L2 claim — its row links to the L2 explorer,
    // while the bottom CTA keeps the L1 sweep link.
    expect(detail.infoRows?.find((r) => r.label === "Transaction ID")?.url).toBe(
      "https://l2.example/tx/0x3333333333333333333333333333333333333333333333333333333333333333",
    )
    expect(detail.explorerUrl).toBe(
      "https://l1.example/tx/0x2222222222222222222222222222222222222222222222222222222222222222",
    )
  })

  it("links the Transaction ID row to L1 when only an L1 tx exists", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "sipaDeposit",
      record: {
        ...baseSipaDeposit,
        phase: "recovered",
        recoveryTxHash: ("0x" + "77".repeat(32)) as SIPADepositRecord["recoveryTxHash"],
      },
    })
    expect(detail.infoRows?.find((r) => r.label === "Transaction ID")?.url).toBe(
      `https://l1.example/tx/${"0x" + "77".repeat(32)}`,
    )
  })

  it("keeps the Transaction ID row link-less while the deposit is pending", () => {
    const detail = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: baseSipaDeposit })
    expect(detail.infoRows?.find((r) => r.label === "Transaction ID")?.url).toBeUndefined()
  })

  it("falls back to zero progress for unknown phases", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "sipaDeposit",
      record: {
        ...baseSipaDeposit,
        phase: "legacy_phase" as SIPADepositRecord["phase"],
      },
    })

    expect(detail.state.kind).toBe("pending")
    if (detail.state.kind !== "pending") {
      throw new Error("expected pending detail")
    }
    expect(Number.isFinite(detail.state.progress)).toBe(true)
    expect(detail.state.progress).toBe(0)
  })

  it("shows the net as the header with a gross/fee breakdown when a fee is set", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "sipaDeposit",
      record: { ...baseSipaDeposit, amount: "100", fee: "250000000000000000" },
    })
    expect(detail.amountFormatted).toBe("+$99.75")
    expect(detail.infoRows?.slice(0, 2)).toEqual([
      { label: "Deposit amount", value: "$100.00" },
      { label: "Deposit fee", value: "-$0.25" },
    ])
  })

  it("reconstructs the gross from netAmount + fee once claimed", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "sipaDeposit",
      record: {
        ...baseSipaDeposit,
        phase: "claimed",
        amount: "99.75",
        netAmount: "99750000000000000000",
        fee: "250000000000000000",
      },
    })
    expect(detail.amountFormatted).toBe("+$99.75")
    expect(detail.infoRows?.slice(0, 2)).toEqual([
      { label: "Deposit amount", value: "$100.00" },
      { label: "Deposit fee", value: "-$0.25" },
    ])
  })

  it("omits the breakdown rows for a record with no persisted fee", () => {
    const detail = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: baseSipaDeposit })
    expect(detail.infoRows?.some((r) => r.label === "Deposit amount")).toBe(false)
    expect(detail.infoRows?.some((r) => r.label === "Deposit fee")).toBe(false)
  })

  it("clamps the net header to zero for a sub-fee recoverable deposit, keeping the status row", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "sipaDeposit",
      record: {
        ...baseSipaDeposit,
        phase: "recoverable",
        amount: "0.10",
        fee: "250000000000000000",
      },
    })
    expect(detail.amountFormatted).toBe("+$0.00")
    expect(detail.infoRows?.some((r) => r.label === "Status")).toBe(true)
  })
})

describe("buildBridgeTxDetailDTO — withdrawals", () => {
  it("renders the 5-rung ladder with the current phase active", () => {
    const detail = buildBridgeTxDetailDTO({ kind: "withdrawal", record: baseWithdrawal })

    expect(detail.kind).toBe("withdrawal")
    expect(detail.flowKind).toBe("withdraw")
    expect(detail.state.kind).toBe("pending")
    expect(detail.highLevelStatus).toBe("pending")
    expect(detail.steps).toEqual(
      expect.arrayContaining([
        { label: "L2 submitted", status: "done", trailing: undefined },
        { label: "Proven", status: "active", trailing: undefined },
      ]),
    )
  })

  it("shows a completed withdrawal with the L1 explorer link", () => {
    const l1TxHash = ("0x" + "55".repeat(32)) as `0x${string}`
    const detail = buildBridgeTxDetailDTO({
      kind: "withdrawal",
      record: {
        ...baseWithdrawal,
        phase: "done",
        l1TxHash,
        endTime: Date.UTC(2026, 1, 15, 11, 40),
      },
    })

    expect(detail.state).toEqual({ kind: "completed" })
    expect(detail.highLevelStatus).toBe("successful")
    expect(detail.steps?.every((step) => step.status === "done")).toBe(true)
    expect(detail.bottomAction).toBe("viewOnEtherscan")
    expect(detail.explorerUrl).toBe(`https://l1.example/tx/${l1TxHash}`)
    // The displayed hash is the L1 release tx, so the row links to Etherscan.
    expect(detail.infoRows?.find((r) => r.label === "Transaction ID")?.url).toBe(
      `https://l1.example/tx/${l1TxHash}`,
    )
  })

  it("shows a recovered swap withdrawal as settled but cancelled, every rung done", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "withdrawal",
      record: {
        ...baseWithdrawal,
        phase: "recovered",
        swapOutput: "USDC",
        endTime: Date.UTC(2026, 1, 15, 11, 40),
      },
    })

    expect(detail.state).toEqual({ kind: "cancelled" })
    expect(detail.highLevelStatus).toBe("cancelled")
    expect(detail.steps?.every((step) => step.status === "done")).toBe(true)
  })

  it("keeps a swapping withdrawal pending on the last rung", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "withdrawal",
      record: { ...baseWithdrawal, phase: "swapping", swapOutput: "USDC" },
    })
    expect(detail.state.kind).toBe("pending")
    expect(detail.steps?.find((step) => step.label === "Completed")?.status).toBe("active")
  })

  it("links the Transaction ID row to the L2 explorer when the record is done without an L1 hash", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "withdrawal",
      record: { ...baseWithdrawal, phase: "done", endTime: Date.UTC(2026, 1, 15, 11, 40) },
    })
    expect(detail.infoRows?.find((r) => r.label === "Transaction ID")?.url).toBe(
      `https://l2.example/tx/${baseWithdrawal.l2TxHash}`,
    )
  })

  it("keeps the Transaction ID row link-less while the withdrawal is pending", () => {
    const detail = buildBridgeTxDetailDTO({ kind: "withdrawal", record: baseWithdrawal })
    expect(detail.infoRows?.find((r) => r.label === "Transaction ID")?.url).toBeUndefined()
  })

  it("overlays a 'taking longer than usual' sub-label on a delayed record (never a failure)", () => {
    delayFlags.delayed = true
    const detail = buildBridgeTxDetailDTO({
      kind: "withdrawal",
      record: { ...baseWithdrawal, phase: "finalizing_l1" },
    })

    expect(detail.state.kind).toBe("pending")
    if (detail.state.kind !== "pending") throw new Error("expected pending detail")
    expect(detail.state.timeRemaining).toBe("Taking longer than usual...")
    // A delayed record stays pending — it is NOT a failure/cancel.
    expect(detail.highLevelStatus).toBe("pending")
  })

  it("keeps the default ETA sub-label when the record is not delayed", () => {
    delayFlags.delayed = false
    const detail = buildBridgeTxDetailDTO({ kind: "withdrawal", record: baseWithdrawal })

    if (detail.state.kind !== "pending") throw new Error("expected pending detail")
    expect(detail.state.timeRemaining).toBe("15 minutes remaining...")
  })

  it("renders a cancel-race failure as the cancelled pill", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "withdrawal",
      record: {
        ...baseWithdrawal,
        phase: "failed",
        cancelReason: "via-on-chain-race",
        endTime: Date.UTC(2026, 1, 15, 11, 20),
      },
    })

    expect(detail.state).toEqual({ kind: "cancelled" })
    expect(detail.highLevelStatus).toBe("cancelled")
  })

  it("falls back to zero progress for unknown withdrawal phases", () => {
    const detail = buildBridgeTxDetailDTO({
      kind: "withdrawal",
      record: { ...baseWithdrawal, phase: "legacy_phase" as WithdrawalRecord["phase"] },
    })

    expect(detail.state.kind).toBe("pending")
    if (detail.state.kind !== "pending") throw new Error("expected pending withdrawal detail")
    expect(detail.state.progress).toBe(0)
    expect(detail.steps).toEqual(
      expect.arrayContaining([{ label: "L2 submitted", status: "active", trailing: undefined }]),
    )
  })
})
