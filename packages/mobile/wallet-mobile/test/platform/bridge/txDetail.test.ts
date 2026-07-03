import { describe, expect, it, vi } from "vitest"
import type { SIPADepositRecord } from "@obsidion/front-core"

vi.mock("../../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://l1.example/tx/${hash}`,
  l2ExplorerTxEffectsBase: () => "https://l2.example/tx/",
}))

import { buildBridgeTxDetailDTO } from "../../../src/platform/bridge/txDetail"

const baseSipaDeposit: SIPADepositRecord = {
  sipaAddress: "0x0000000000000000000000000000000000000001",
  recipientL2Address: "0x" + "11".repeat(32),
  messageSecret: "0x" + "22".repeat(32),
  recipientHash: "0x" + "33".repeat(32),
  recoveryAddress: "0x0000000000000000000000000000000000000009",
  l1ChainId: 11155111,
  amount: "200.00",
  tokenSymbol: "USDC",
  walletAddress: "0x0000000000000000000000000000000000000002",
  walletName: "Rainbow",
  walletProvider: "rainbow",
  phase: "sweeping",
  startTime: Date.UTC(2026, 1, 15, 11, 15),
} as SIPADepositRecord

describe("buildBridgeTxDetailDTO (SIPA — the only bridge source)", () => {
  it("keeps SIPA phase information in transaction detail", () => {
    const detail = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: baseSipaDeposit })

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
})
