/**
 * Where a deposit came from, in the deposit detail sheet. The funder and the funding transaction are
 * the pair that identifies the transfer, so both hold their row from the moment the sheet opens —
 * a record whose funding transfer has not been read yet says so rather than dropping the row.
 */
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import type { Address, Hash } from "viem"
import type { SIPADepositRecord } from "@obsidion/front-core"

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readFundingTransfers: async () => [
    { from: `0x${"f0".repeat(20)}`, txHash: `0x${"e6".repeat(32)}`, amount: 11n * 10n ** 18n },
  ],
}))
vi.mock("../src/config/oxideTuple", () => ({
  l1PublicClient: () => ({}),
}))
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
// The DS drags in liquid-glass optics jsdom can't render; this test is about the sheet's rows.
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div data-testid="row">
      <span data-testid="label">{label}</span>
      <span data-testid="value">{value}</span>
    </div>
  ),
  Icon: () => null,
  PrimaryGradientButton: () => null,
  StatusBadge: () => null,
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

const record = (patch: Partial<SIPADepositRecord> = {}): SIPADepositRecord =>
  ({
    sipaAddress: `0x${"11".repeat(20)}`,
    recipientL2Address: `0x${"0a".repeat(32)}`,
    messageSecret: "0x01",
    recipientHash: "0x02",
    recoveryAddress: `0x${"bb".repeat(20)}`,
    l1ChainId: 11155111,
    amount: "18",
    tokenSymbol: "DAI",
    phase: "claimed",
    startTime: 1_700_000_000_000,
    ...patch,
  } as SIPADepositRecord)

describe("DepositDetailModal attribution rows", () => {
  let container: HTMLDivElement
  let root: Root

  const valueOf = (label: string) =>
    Array.from(container.querySelectorAll("[data-testid='row']"))
      .find((row) => row.querySelector("[data-testid='label']")?.textContent === label)
      ?.querySelector("[data-testid='value']")?.textContent

  const show = (r: SIPADepositRecord, registrationTag?: string) =>
    act(async () => {
      root.render(
        <DepositDetailModal
          record={r}
          registrationTag={registrationTag}
          amount="+18 DAI"
          onClose={vi.fn()}
        />,
      )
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

  it("names the L1 account that paid, linked to its explorer page", async () => {
    await show(record({ fundingFromAddress: FUNDER, fundingTxHash: FUNDING_TX }))

    expect(valueOf("Funder")).toBeTruthy()
    expect(container.querySelector<HTMLAnchorElement>("a[href*='address']")?.href).toContain(FUNDER)
    expect(valueOf("Funding transaction")).toBeTruthy()
  })

  it("falls back to the account this wallet funded from", async () => {
    await show(record({ walletAddress: WALLET }))

    expect(container.querySelector<HTMLAnchorElement>("a[href*='address']")?.href).toContain(WALLET)
  })

  it("holds both rows while the funding transfer is still unread", async () => {
    await show(record({ phase: "broadcast" }))

    expect(valueOf("Funder")).toBe("Detecting…")
    expect(valueOf("Funding transaction")).toBe("Detecting…")
  })

  it("a registration deposit's breakdown reconciles the fee the registry took", async () => {
    await show(
      record({
        netAmount: (9_750n * 10n ** 15n).toString(),
        fee: (250n * 10n ** 15n).toString(),
        amount: "9.75",
        tokenAddress: `0x${"da".repeat(20)}` as Address,
      }),
      "taga",
    )
    // The transfer read resolves after the first paint.
    await act(async () => {})
    expect(valueOf("Deposited")).toBe("11 DAI")
    expect(valueOf("Registration fee")).toBe("1 DAI")
    expect(valueOf("Deposit fee")).toBe("0.25 DAI")
  })
})
