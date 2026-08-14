import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import type { SIPADepositRecord } from "@obsidion/front-core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  ),
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
  TopNavIconButton: ({ onClick }: { onClick: () => void }) => (
    <button aria-label="Close" onClick={onClick} />
  ),
}))

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ l1ChainId: 11155111 }),
}))

const { DepositDetailModal } = await import("../src/ui/screens/DepositDetailModal")

const FUNDER = "0x39dd57b9f2b16e5c9e9e35e18b73c8a2a5d1f7c4"
const FUNDING_TX = `0x${"cd".repeat(32)}`

function record(overrides: Partial<SIPADepositRecord> = {}): SIPADepositRecord {
  return {
    sipaAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    recipientL2Address: `0x${"0a".repeat(32)}`,
    messageSecret: `0x${"11".repeat(32)}`,
    recipientHash: `0x${"22".repeat(32)}`,
    recoveryAddress: "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a",
    l1ChainId: 11155111,
    amount: "12.5",
    netAmount: "12250000000000000000",
    tokenSymbol: "BOLD",
    phase: "claimed",
    startTime: 1_800_000_000_000,
    fundingFromAddress: FUNDER,
    fundingTxHash: FUNDING_TX,
    ...overrides,
  } as SIPADepositRecord
}

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe("DepositDetailModal", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function render(rec: SIPADepositRecord, onClose: () => void = () => {}) {
    await act(async () => {
      root.render(<DepositDetailModal record={rec} onClose={onClose} />)
    })
  }

  it("links funder and funding tx to Etherscan on a public chain", async () => {
    await render(record())
    const links = [...container.querySelectorAll("a")].map((a) => a.href)
    expect(links).toContain(`https://sepolia.etherscan.io/address/${FUNDER}`)
    expect(links).toContain(`https://sepolia.etherscan.io/tx/${FUNDING_TX}`)
  })

  it("renders plain truncated text on a chain with no explorer (anvil)", async () => {
    await render(record({ l1ChainId: 31337 }))
    expect(container.querySelectorAll("a")).toHaveLength(0)
    expect(container.textContent).toContain(FUNDER.slice(0, 5))
  })

  it("shows the detecting state while attribution has not landed", async () => {
    await render(record({ fundingFromAddress: undefined, fundingTxHash: undefined, walletAddress: undefined }))
    expect(container.textContent).toContain("Detecting…")
    expect(container.querySelectorAll("a")).toHaveLength(0)
  })

  it("fires onClose from the close button", async () => {
    const onClose = vi.fn()
    await render(record(), onClose)
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click())
    expect(onClose).toHaveBeenCalledOnce()
  })
})
