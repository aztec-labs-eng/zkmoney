/**
 * The accountless pay sheet's cost disclosure: the token deduction is named the deposit fee, and the
 * external transfer's gas is called out as the payer's own cost on top of the figures shown.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RequestInlinePacket } from "@obsidion/front-core"
import type { AccountlessResolveResult } from "../src/features/requests/accountlessRequest"

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "sandbox", l1ChainId: 31337, l1RpcUrl: "http://127.0.0.1:8545" }),
}))
// The sheet only offers the connect entry; wagmi stays out of jsdom.
vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({ account: null, connect: vi.fn() }),
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: ({ title }: { title: string }) => <button type="button">{title}</button>,
  TopNavIconButton: () => null,
}))

const { ExternalWalletPayModal } = await import("../src/features/requests/ExternalWalletPayModal")

const GAS = "Ethereum network gas is paid separately by your external wallet."
const SIPA = `0x${"aa".repeat(20)}`

const packet = (amountAtomic: bigint): RequestInlinePacket => ({
  requestId: `0x${"0a".repeat(32)}`,
  requesterTag: "alice",
  amountAtomic,
  tokenDecimals: 6,
  tokenSymbol: "DAI",
  networkId: "0xrollup",
})
const result = (amountAtomic: bigint): AccountlessResolveResult => ({
  sipaAddress: SIPA,
  feeAtomic: 500_000n,
  grossAtomic: amountAtomic > 0n ? amountAtomic + 500_000n : 0n,
  paymentUri: `ethereum:${SIPA}`,
})

let container: HTMLDivElement
let root: Root

async function render(amountAtomic: bigint) {
  await act(async () => {
    root.render(
      <ExternalWalletPayModal
        packet={packet(amountAtomic)}
        result={result(amountAtomic)}
        onClose={vi.fn()}
      />,
    )
  })
}

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("ExternalWalletPayModal", () => {
  it("names the deduction the deposit fee and says gas is paid on top of the total", async () => {
    await render(24_000_000n)
    expect(container.textContent).toContain("Deposit fee$0.50")
    expect(container.textContent).toContain("Total to send$24.50")
    expect(container.textContent).toContain(
      "Send $24.50 — the requested amount plus the deposit fee.",
    )
    expect(container.textContent).toContain(GAS)
  })

  it("keeps the gas note on an any-amount request", async () => {
    await render(0n)
    expect(container.textContent).toContain("Deposit fee$0.50")
    expect(container.textContent).not.toContain("Total to send")
    expect(container.textContent).toContain(GAS)
  })
})
