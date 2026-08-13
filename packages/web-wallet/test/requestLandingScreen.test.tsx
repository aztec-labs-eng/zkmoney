import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { encodeRequestInline } from "../../front-core/src/core/paymentRequest/requestInlineCodec"

const SIPA = `0x${"aa".repeat(20)}`
const L2_TOKEN = `0x${"1b".repeat(32)}`
const ROLLUP = "0xrollup"

const fragment = encodeRequestInline({
  requestId: `0x${"0a".repeat(32)}`,
  requesterTag: "alice",
  requesterAddress: `0x${"2c".repeat(32)}`,
  amountAtomic: 1_000_000n,
  tokenAddress: L2_TOKEN,
  tokenDecimals: 6,
  tokenSymbol: "BOLD",
  networkId: ROLLUP,
  sipaAddress: SIPA,
})

vi.mock("@obsidion/front-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/front-core")>()
  const codec = await import("../../front-core/src/core/paymentRequest/requestInlineCodec")
  return {
    ...actual,
    encodeRequestInline: codec.encodeRequestInline,
    decodeRequestInline: codec.decodeRequestInline,
  }
})

vi.mock("../src/features/identity/walletIdentity", () => ({
  loadOnboardedIdentity: () => null,
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({
    network: "sandbox",
    nodeUrl: "http://127.0.0.1:8080",
    l1ChainId: 31337,
    l1Chain: { name: "anvil" },
  }),
  l1Transport: () => ({}),
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: () => new Promise(() => {}),
}))
vi.mock("@aztec/aztec.js/node", () => ({
  createAztecNodeClient: () => ({
    getL1ContractAddresses: () => new Promise(() => {}),
  }),
}))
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

  it("paints the embedded SIPA before CCIP or fee resolution returns", async () => {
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

    expect(container.textContent).toContain(SIPA)
    expect(container.querySelector('[aria-label="Payment QR code"]')?.innerHTML).toContain(SIPA)
    expect(container.textContent).not.toContain("up to a minute")
    expect(container.textContent).not.toContain("spinner")
    expect(container.textContent).not.toContain("marked as paid automatically")
  })
})
