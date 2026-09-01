import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { encodeRequestInline, type RequestInlinePacket } from "@obsidion/front-core"

const SIPA = `0x${"aa".repeat(20)}`
const L1_TOKEN = `0x${"22".repeat(20)}`
const L2_TOKEN = `0x${"1b".repeat(32)}`
const ROLLUP = "0xrollup"
const CHAIN_ID = 31337

function fragmentFor(over: Partial<RequestInlinePacket> = {}): string {
  return encodeRequestInline({
    requestId: `0x${"0a".repeat(32)}`,
    requesterTag: "alice",
    requesterAddress: `0x${"2c".repeat(32)}`,
    amountAtomic: 1_000_000n,
    tokenAddress: L2_TOKEN,
    tokenDecimals: 6,
    tokenSymbol: "DAI",
    networkId: ROLLUP,
    sipaAddress: SIPA,
    note: "Pizza dinner",
    ...over,
  })
}

const { resolve } = vi.hoisted(() => ({ resolve: vi.fn() }))

vi.mock("../src/features/identity/walletIdentity", () => ({
  loadOnboardedIdentity: () => null,
}))
vi.mock("../src/config/env", async () => {
  const { http } = await import("viem")
  const { foundry } = await import("viem/chains")
  return {
    getConfig: () => ({
      network: "sandbox",
      nodeUrl: "http://127.0.0.1:8080",
      l1ChainId: CHAIN_ID,
      l1Chain: foundry,
    }),
    l1Transport: () => http("http://127.0.0.1:8545"),
  }
})
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  createNode: () => ({ getL1ContractAddresses: async () => ({ rollupAddress: ROLLUP }) }),
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => ({ token: L1_TOKEN, l2Token: L2_TOKEN }),
  requireTupleField: (tuple: Record<string, unknown>, key: string) => tuple[key],
}))
vi.mock("../src/features/requests/accountlessRequest", () => ({
  resolveAccountlessRequest: resolve,
}))
// The sheet pulls wagmi/RainbowKit; the landing is what these cover.
vi.mock("../src/features/requests/ExternalWalletPayModal", () => ({
  ExternalWalletPayModal: () => <div>pay-sheet</div>,
}))
vi.mock("@obsidion/web-ds", () => ({
  AuroraBackground: () => null,
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  ScreenNavBar: ({ title }: { title: string }) => <div>{title}</div>,
  Spinner: () => <div>spinner</div>,
}))

const { RequestLandingScreen } = await import("../src/features/requests/RequestLandingScreen")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe("RequestLandingScreen accountless landing", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    resolve.mockReset()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function render(fragment: string) {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/request#${fragment}`]}>
          <Routes>
            <Route path="/request" element={<RequestLandingScreen />}>
              <Route index element={<div>signup</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
    })
  }

  const button = (text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!
  const click = async (text: string) => {
    await act(async () => {
      button(text).dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  }

  it("holds the external-wallet row until the address and fee resolve", async () => {
    resolve.mockReturnValue(new Promise(() => {}))
    await render(fragmentFor())

    expect(container.textContent).toContain("Someone requested")
    expect(container.textContent).toContain("$1")
    expect(container.textContent).toContain("Pizza dinner")
    // Signing up never waits on the L1 legs; quoting an onchain payment does.
    expect(button("Pay with zk.money").disabled).toBe(false)
    expect(button("Pay with an external wallet").disabled).toBe(true)
  })

  it("quotes amount plus fee and opens the pay sheet once resolved", async () => {
    resolve.mockResolvedValue({
      sipaAddress: SIPA,
      feeAtomic: 500_000n,
      grossAtomic: 1_500_000n,
      paymentUri: `ethereum:${L1_TOKEN}@${CHAIN_ID}/transfer?address=${SIPA}&uint256=1500000`,
    })
    await render(fragmentFor())

    expect(button("Pay with an external wallet").textContent).toContain("Pay $1.50 with fee")
    await click("Pay with an external wallet")
    expect(container.textContent).toContain("pay-sheet")
  })

  it("hands the fragment to the signup outlet, to be replayed once there is an identity", async () => {
    resolve.mockReturnValue(new Promise(() => {}))
    await render(fragmentFor())

    await click("Pay with zk.money")
    expect(container.textContent).toContain("signup")
    expect(container.textContent).not.toContain("Choose a method to pay")
  })
})
