/**
 * Deposit detail sheet — source wallet, dollar facts, and the Figma status words
 * (Receiving / Completed / Canceled). Funding hash holds its row from the moment the sheet opens.
 */
import { act } from "react"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import type { Address, Hash } from "viem"
import type { BridgeInRecord, SipaDeposit } from "@obsidion/front-core"
import { shortL1Addr } from "../../../src/ui/format"

import { DepositDetailModal } from "../../../src/ui/screens/DepositDetailModal"
import { whenLabel } from "../../../src/ui/detailRows"
import { seedBridgeBootConfig } from "../../support/seedBootConfig"
import copy from "../../../src/ui/screens/DepositDetailModal.copy"
import { closeSession } from "../../../src/session/session"
import { openTestSession } from "../../support/session"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const FUNDER = `0x${"f0".repeat(20)}` as Address
const WALLET = `0x${"a1".repeat(20)}`
const FUNDING_TX = `0x${"e6".repeat(32)}` as Hash
// Everything the deposit does not credit.
const FEE = "750000000000000000"

const record = (patch: Partial<SipaDeposit> = {}): SipaDeposit =>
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
    netAmount: "114250000000000000000",
    phase: "claimed",
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_000_000,
    walletName: "Rainbow",
    ...patch,
  } as SipaDeposit)

beforeEach(() => void openTestSession())
afterEach(closeSession)

describe("DepositDetailModal", () => {
  let container: HTMLDivElement
  let root: Root

  // The value as read aloud: an icon's initial is hidden from it.
  const valueOf = (label: string) => {
    const value = Array.from(container.querySelectorAll(".ww-sheet__fact"))
      .find((row) => row.querySelector("span")?.textContent === label)
      ?.querySelector("b, a")
      ?.cloneNode(true) as Element | undefined
    value?.querySelectorAll("[aria-hidden]").forEach((hidden) => hidden.remove())
    return value?.textContent?.replace(/\s+/g, " ").trim()
  }

  /** The figure the sheet leads with, above the facts card. */
  const headline = () => container.querySelector(".ww-sheet__title span")?.textContent?.trim()

  /** The date under that figure. */
  const subtitle = () => container.querySelector(".ww-sheet__title small")?.textContent?.trim()

  const show = (r: SipaDeposit, bridgeIn?: { record: BridgeInRecord; walletName?: string }) =>
    act(async () => {
      root.render(<DepositDetailModal record={r} bridgeIn={bridgeIn} onClose={vi.fn()} />)
    })
  const labels = () =>
    Array.from(container.querySelectorAll(".ww-sheet__fact")).map(
      (row) => row.querySelector("span")?.textContent,
    )

  beforeAll(async () => {
    // The profile's bridge names the origin chain.
    await seedBridgeBootConfig({
      provider: "across",
      apiUrl: "https://across.example/api",
      chains: [
        {
          chainId: 8453,
          name: "Base",
          etaMinutes: 7,
          rpcUrl: "https://base.example",
          in: [],
          out: [],
        },
      ],
    })
    // The sheet's token read goes to the profile's manifest host; the test stays offline.
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")))
  })
  afterAll(() => vi.unstubAllGlobals())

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
    expect(container.textContent).toContain(shortL1Addr(FUNDER))
  })

  it("names only the account this wallet funded from when the source wallet is unnamed", async () => {
    await show(record({ walletName: undefined, walletAddress: WALLET }))

    expect(container.textContent).not.toContain("Wallet")
    expect(container.textContent).toContain(shortL1Addr(WALLET))
  })

  it("holds the tx-hash row while the funding transfer is still unread", async () => {
    await show(record({ phase: "broadcast", endTime: undefined, fundingTxHash: undefined }))

    expect(valueOf(copy.txHash)).toBe("--")
    expect(container.textContent).toContain("--")
    expect(valueOf("Status")).toContain("Receiving")
  })

  it("dates a pending deposit by when it started, having no end to date it by", async () => {
    await show(record({ phase: "funding", endTime: undefined }))

    expect(subtitle()).toBe(whenLabel(1_700_000_000_000))
    expect(subtitle()).not.toBe("--")
  })

  it("names the token the funder sent over the one the sweep credited", async () => {
    await show(
      record({ fundingTokenSymbol: "USDC", fundingFromAddress: FUNDER, fundingTxHash: FUNDING_TX }),
    )

    expect(valueOf("Token")).toBe("USDC → DAI") // slice-check-ignore: coin and chain names, not copy
    // The sweep swapped it: the fee and the credit are in the DAI it settled in.
    expect(valueOf("Received")).toBe("114.25 DAI") // slice-check-ignore: a figure, not copy
  })

  it("leads with what lands on L2, with dollar amounts and Completed once it has credited", async () => {
    await show(record({ fundingFromAddress: FUNDER, fundingTxHash: FUNDING_TX }))

    expect(headline()).toBe("$114.25")
    expect(valueOf("Sent")).toBe("$115")
    // The whole deduction, in dollars; gross and net are its two sides.
    expect(valueOf("Fee")).toBe("-$0.75")
    expect(valueOf("Received")).toBe("114.25 DAI") // slice-check-ignore: a figure, not copy
    expect(valueOf("Status")).toContain("Completed")
    expect(container.querySelector<HTMLAnchorElement>("a[href*='tx']")?.href).toContain(FUNDING_TX)
  })

  it("keeps the deposit address and every on-chain leg as explorer rows", async () => {
    const sweep = `0x${"5e".repeat(32)}` as Hash
    const recovery = `0x${"4e".repeat(32)}` as Hash
    await show(
      record({
        fundingFromAddress: FUNDER,
        fundingTxHash: FUNDING_TX,
        sweepTxHash: sweep,
        recoveryTxHash: recovery,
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
  })

  it("shows a pending wallet deposit's amount rather than a dash", async () => {
    // The transfer is broadcast and nothing has been discovered yet — the figure is still known.
    await show(
      record({
        phase: "funding",
        amount: "10.5",
        fee: "500000000000000000",
        netAmount: undefined,
        endTime: undefined,
        fundingTxHash: FUNDING_TX,
      }),
    )

    expect(headline()).toBe("$10")
    expect(valueOf("Sent")).toBe("$10.50")
    expect(valueOf("Fee")).toBe("-$0.50")
    expect(valueOf("Received")).toBe("10 DAI")
  })

  it("leads with the gross for a deposit that will never credit L2", async () => {
    await show(record({ phase: "recoverable", endTime: undefined }))

    expect(headline()).toBe("$115")
  })

  describe("paid by a bridge-in", () => {
    const DEPOSITOR = `0x${"d0".repeat(20)}` as Address
    const ORIGIN_TX = `0x${"0b".repeat(32)}` as Hash
    const FILL_TX = `0x${"f1".repeat(32)}` as Hash
    const bridged: BridgeInRecord = {
      originTxHash: ORIGIN_TX,
      originChainId: 8453,
      depositor: DEPOSITOR,
      recipient: record().sipaAddress as Address,
      symbol: "USDC",
      inputAmount: "20500000",
      outputAmount: "20000000000000000000",
      fee: "500000",
      inputDecimals: 6,
      outputSymbol: "DAI",
      outputDecimals: 18,
      status: "filled",
      fillTxHash: FILL_TX,
      startTime: 1_700_000_000_000,
    }
    const funded = record({ fundingFromAddress: FUNDER, fundingTxHash: FUNDING_TX })

    it("says what left the origin chain, in its coin, with one dollar fee and both legs", async () => {
      await show(funded, { record: bridged, walletName: "Rabby" })

      expect(valueOf(copy.from)).toBe(`Rabby · ${shortL1Addr(DEPOSITOR)}`) // slice-check-ignore: a wallet name and address, not copy
      expect(container.textContent).not.toContain(shortL1Addr(FUNDER))
      expect(valueOf("Token")).toBe("USDC → DAI") // slice-check-ignore: coin and chain names, not copy
      expect(valueOf("Network")).toBe("Base → Ethereum") // slice-check-ignore: coin and chain names, not copy
      expect(valueOf("Sent")).toBe("20.50 USDC") // slice-check-ignore: a figure, not copy
      // The bridge's 0.50 USDC at the quote's rate plus the deposit's 0.75.
      expect(valueOf("Fee")).toBe("-$1.25")
      expect(valueOf(copy.txHash)).toContain(ORIGIN_TX.slice(0, 6))
      expect(valueOf(copy.bridgeTx)).toContain(FILL_TX.slice(0, 6))
      const links = Array.from(container.querySelectorAll("a")).map((a) => a.href)
      expect(links).toContain(`https://basescan.org/tx/${ORIGIN_TX}`)
      expect(links).toContain(`https://basescan.org/address/${DEPOSITOR}`)
      expect(links).toContain(`https://sepolia.etherscan.io/tx/${FILL_TX}`)
      expect(links.some((href) => href.includes(FUNDING_TX))).toBe(false)
      // What landed is still the deposit's own.
      expect(valueOf("Received")).toBe("114.25 DAI") // slice-check-ignore: a figure, not copy
    })

    it("prices the bridge's fee at the provider's dollar figure when the record has one", async () => {
      await show(funded, { record: { ...bridged, feeUsd: "0.4" } })
      expect(valueOf("Fee")).toBe("-$1.15")
    })

    it("names the depositor alone when the wallet is unsaved", async () => {
      await show(funded, { record: bridged })
      expect(valueOf(copy.from)).toBe(shortL1Addr(DEPOSITOR))
    })

    it("keeps a plain deposit's rows without one", async () => {
      await show(funded)
      expect(labels()).not.toContain(copy.bridgeTx)
      expect(valueOf("Network")).toBe("Ethereum")
      expect(valueOf("Sent")).toBe("$115")
      expect(valueOf(copy.txHash)).toContain(FUNDING_TX.slice(0, 6))
    })
  })
})
