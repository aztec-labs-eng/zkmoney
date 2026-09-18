/**
 * Deposit detail sheet — source wallet, dollar facts, and the Figma status words
 * (Receiving / Completed / Canceled). Funding hash holds its row from the moment the sheet opens.
 */
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import type { Address, Hash } from "viem"
import type { SIPADepositRecord } from "@obsidion/front-core"

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111, network: "testnet", nodeUrl: "http://node.invalid" }),
}))
vi.mock("../src/lib/explorer", () => ({
  l1TxUrl: (_chainId: number, hash: string) => `https://etherscan.invalid/tx/${hash}`,
  l1AddressUrl: (_chainId: number, address: string) =>
    `https://etherscan.invalid/address/${address}`,
  l2TxUrl: () => undefined,
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: () => null,
  Spinner: () => null,
  TopNavIconButton: () => null,
}))

const { DepositDetailModal } = await import("../src/ui/screens/DepositDetailModal")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const FUNDER = `0x${"f0".repeat(20)}` as Address
const WALLET = `0x${"a1".repeat(20)}`
const FUNDING_TX = `0x${"e6".repeat(32)}` as Hash
// Everything the deposit does not credit, and the portal's share of it.
const FEE = "750000000000000000"
const CUT = "250000000000000000"

const record = (patch: Partial<SIPADepositRecord> = {}): SIPADepositRecord =>
  ({
    sipaAddress: `0x${"11".repeat(20)}`,
    recipientL2Address: `0x${"0a".repeat(32)}`,
    messageSecret: "0x01",
    recipientHash: "0x02",
    recoveryAddress: `0x${"bb".repeat(20)}`,
    l1ChainId: 11155111,
    amount: "115",
    tokenSymbol: "DAI",
    fee: FEE,
    fpcFundingCut: CUT,
    netAmount: "114250000000000000000",
    phase: "claimed",
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_000_000,
    walletName: "Rainbow",
    ...patch,
  } as SIPADepositRecord)

describe("DepositDetailModal", () => {
  let container: HTMLDivElement
  let root: Root

  const valueOf = (label: string) =>
    Array.from(container.querySelectorAll(".ww-sheet__fact"))
      .find((row) => row.querySelector("span")?.textContent === label)
      ?.querySelector("b, a")
      ?.textContent?.replace(/\s+/g, " ")
      .trim()

  const show = (r: SIPADepositRecord) =>
    act(async () => {
      root.render(<DepositDetailModal record={r} onClose={vi.fn()} />)
    })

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

  it("names the source wallet over the funder address", async () => {
    await show(record({ fundingFromAddress: FUNDER, fundingTxHash: FUNDING_TX }))

    expect(container.textContent).toContain("Rainbow")
    expect(container.textContent).toContain(FUNDER.slice(0, 6))
  })

  it("falls back to the account this wallet funded from", async () => {
    await show(record({ walletName: undefined, walletAddress: WALLET }))

    expect(container.textContent).toContain("Wallet")
    expect(container.textContent).toContain(WALLET.slice(0, 6))
  })

  it("holds the tx-hash row while the funding transfer is still unread", async () => {
    await show(record({ phase: "broadcast", endTime: undefined, fundingTxHash: undefined }))

    expect(valueOf("Tx Hash")).toBe("--")
    expect(container.textContent).toContain("--")
    expect(valueOf("Status")).toContain("Detecting funds")
  })

  it("shows dollar amounts and Completed once the deposit has credited", async () => {
    await show(record({ fundingFromAddress: FUNDER, fundingTxHash: FUNDING_TX }))

    expect(valueOf("Sent")).toBe("$115")
    // The whole deduction, the portal's cut included; gross and net are its two sides.
    expect(valueOf("Fee")).toBe("$0.75")
    expect(valueOf("Received")).toBe("$114.25")
    expect(valueOf("Status")).toContain("Completed")
    expect(container.querySelector<HTMLAnchorElement>("a[href*='tx']")?.href).toContain(FUNDING_TX)
  })

  it("keeps what a swapped deposit was paid in apart from the DAI it credited", async () => {
    // 100.50 USDC swapped at 0.999, less the 0.50 DAI fee: 99.8995 DAI credited.
    await show(
      record({
        fundedAmount: "100.5",
        fundedTokenSymbol: "USDC",
        amount: "99.8995",
        netAmount: "99899500000000000000",
        fee: "500000000000000000",
        fpcFundingCut: "100000000000000000",
      }),
    )

    expect(container.textContent).toContain("$100.50")
    expect(valueOf("Token")).toBe("USDC")
    expect(valueOf("Sent")).toBe("100.50 USDC")
    expect(valueOf("Converted to DAI")).toBe("100.40 DAI")
    expect(valueOf("Fee")).toBe("$0.50")
    expect(valueOf("Received")).toBe("99.90 DAI")
  })

  it("reads Sent from the funded fields and shows no conversion for a DAI deposit", async () => {
    await show(record({ fundedAmount: "115", fundedTokenSymbol: "DAI" }))

    expect(valueOf("Token")).toBe("DAI")
    expect(valueOf("Sent")).toBe("$115")
    expect(valueOf("Received")).toBe("$114.25")
    expect(container.textContent).not.toContain("Converted")
  })

  it("keeps the deposit address and every on-chain leg as explorer rows", async () => {
    const sweep = `0x${"5e".repeat(32)}` as Hash
    const recovery = `0x${"4e".repeat(32)}` as Hash
    const claim = `0x${"c1".repeat(64)}`
    await show(
      record({
        fundingFromAddress: FUNDER,
        fundingTxHash: FUNDING_TX,
        sweepTxHash: sweep,
        recoveryTxHash: recovery,
        claimTxHash: claim,
      }),
    )

    expect(valueOf("Deposit address")).toContain(record().sipaAddress.slice(0, 6))
    expect(
      Array.from(container.querySelectorAll("a")).some((a) =>
        a.href.includes(record().sipaAddress),
      ),
    ).toBe(true)
    expect(valueOf("Sweep tx")).toContain(sweep.slice(0, 6))
    expect(valueOf("Recovery tx")).toContain(recovery.slice(0, 6))
    expect(valueOf("Claim tx")).toContain(claim.slice(0, 6))
  })

  it("calls an unexpected error Canceled", async () => {
    await show(record({ phase: "failed", endTime: 1_700_000_000_000 }))

    expect(valueOf("Status")).toContain("Cancelled")
  })
})
