/**
 * The amount breakdown in the withdrawal detail sheet. The hero already states the burn amount, so
 * what is pinned is the two rows that account for where it goes — the fee the portal takes out of it
 * and what reaches the recipient — and the records that get no breakdown at all: one written before
 * the tip was recorded, and one that released nothing.
 */
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import type { Hex } from "viem"
import { parseUnits } from "viem"
import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import type { WithdrawalRecord } from "@obsidion/front-core"

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111, network: "testnet", nodeUrl: "http://node.invalid" }),
}))
vi.mock("../src/lib/explorer", () => ({
  l1TxUrl: () => null,
  l1AddressUrl: () => null,
  l2TxUrl: () => undefined,
}))
// The DS drags in liquid-glass optics jsdom can't render; this test is about the sheet's rows.
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div data-testid="row">
      <span data-testid="label">{label}</span>
      <span data-testid="value">{value}</span>
    </div>
  ),
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: () => null,
  Spinner: () => null,
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
  TopNavIconButton: () => null,
}))

const { WithdrawalDetailModal } = await import("../src/ui/screens/WithdrawalDetailModal")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const TIP = WITHDRAW_PROCESSOR_TIP.toString()

const record = (patch: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_1",
  recipient: `0x${"dd".repeat(20)}`,
  recipientProvenance: "saved-recipient",
  amount: "120",
  rawAmount: parseUnits("120", 18).toString(),
  processorTip: TIP,
  tokenSymbol: "DAI",
  phase: "done",
  startTime: 1_700_000_000_000,
  endTime: 1_700_000_600_000,
  l2TxHash: `0x${"0a".repeat(32)}` as Hex,
  ...patch,
})

describe("WithdrawalDetailModal amount breakdown", () => {
  let container: HTMLDivElement
  let root: Root

  const rows = () =>
    Array.from(container.querySelectorAll("[data-testid='row']")).map((row) => [
      row.querySelector("[data-testid='label']")?.textContent,
      row.querySelector("[data-testid='value']")?.textContent,
    ])
  const labels = () => rows().map(([label]) => label)

  const show = async (r: WithdrawalRecord) => {
    await act(async () => {
      root.render(<WithdrawalDetailModal record={r} amount="-120 DAI" onClose={vi.fn()} />)
    })
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("accounts for where the burn amount goes in two rows, ahead of the recipient", async () => {
    await show(record())

    expect(rows()).toEqual(
      expect.arrayContaining([
        ["Withdrawal fee", "0.1 DAI"],
        ["Recipient receives", "119.9 DAI"],
      ]),
    )
    expect(labels().indexOf("Withdrawal fee")).toBeLessThan(labels().indexOf("Recipient receives"))
    expect(labels().indexOf("Recipient receives")).toBeLessThan(labels().indexOf("Recipient"))
  })

  it("states the burn amount once, in the hero the feed row shows", async () => {
    await show(record())

    expect(container.textContent).toContain("-120 DAI")
    expect(labels()).not.toContain("Withdrawn")
  })

  it("shows no breakdown for a record written without the tip", async () => {
    await show(record({ processorTip: undefined }))

    expect(labels()).not.toContain("Withdrawal fee")
    expect(labels()).not.toContain("Recipient receives")
    expect(labels()).toContain("Recipient")
  })

  it("shows no breakdown for a failed withdrawal, which released nothing", async () => {
    await show(record({ phase: "failed", error: "Withdrawal transaction dropped in a reorg" }))

    expect(labels()).not.toContain("Recipient receives")
  })

  it("shows no breakdown when the tip takes the whole amount", async () => {
    await show(record({ amount: "0.1", rawAmount: TIP }))

    expect(labels()).not.toContain("Recipient receives")
  })
})
