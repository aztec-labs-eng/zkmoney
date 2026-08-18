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
    tokenSymbol: "BOLD",
    networkId: ROLLUP,
    sipaAddress: SIPA,
    ...over,
  })
}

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
// The slow leg (deposit-fee read + tag pin) — never settles, so the pre-resolve UI is what renders.
vi.mock("../src/features/requests/accountlessRequest", () => ({
  resolveAccountlessRequest: () => new Promise(() => {}),
}))
vi.mock("uqr", () => ({
  renderSVG: (value: string) => `<svg data-uri="${value}"></svg>`,
}))
vi.mock("@obsidion/web-ds", () => ({
  AuroraBackground: () => null,
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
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

describe("RequestLandingScreen accountless embedded SIPA", () => {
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

  async function render(fragment: string) {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/request#${fragment}`]}>
          <Routes>
            <Route path="/request" element={<RequestLandingScreen />}>
              <Route index element={<div />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
    })
  }

  function qrUri(): string | undefined {
    return container
      .querySelector('[aria-label="Payment QR code"] svg')
      ?.getAttribute("data-uri") as string | undefined
  }

  it("paints an any-amount link from the fragment, without waiting on the fee read", async () => {
    await render(fragmentFor({ amountAtomic: 0n }))

    // A scannable EIP-681 URI — token and chain included, never a bare address.
    expect(qrUri()).toBe(`ethereum:${L1_TOKEN}@${CHAIN_ID}/transfer?address=${SIPA}`)
    expect(container.textContent).toContain(SIPA)
    expect(container.textContent).not.toContain("up to a minute")
  })

  it("holds the QR for a fixed-amount link until the fee is known", async () => {
    await render(fragmentFor())

    // The URI must carry amount + deposit fee; painting early would tell the payer to underpay.
    expect(qrUri()).toBeUndefined()
    expect(container.textContent).toContain("spinner")
    expect(container.textContent).not.toContain("up to a minute")
  })
})
