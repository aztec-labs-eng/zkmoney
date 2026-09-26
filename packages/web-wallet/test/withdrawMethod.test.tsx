/**
 * The method step in front of `/withdraw`: gated on the manifest's swap escrow factory, the fresh
 * branch picked by default, Continue routing to the picked branch, the back arrow to the home.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { Network } from "@obsidion/core/constants"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const env = vi.hoisted(() => ({
  network: "sandbox" as string,
  tuple: undefined as (() => Promise<{ swapEscrowFactory?: string }>) | undefined,
}))

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: env.network, l1ChainId: 11155111, l1RpcUrl: "" }),
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: () => env.tuple?.() ?? new Promise(() => {}),
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({ account: null, walletName: null, connect: vi.fn(), disconnect: vi.fn() }),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  ContactStorage: { get: () => ({ getEntries: async () => [] }) },
  useBalance: () => ({ walletAsset: null }),
}))
vi.mock("../src/features/withdraw/WithdrawToWalletModal", () => ({
  WithdrawToWalletModal: () => null,
}))
vi.mock("../src/features/withdraw/WithdrawPrivacyDisclaimer", () => ({
  WithdrawPrivacyDisclaimer: () => null,
  isWithdrawPrivacyDisclaimerHidden: () => true,
}))
vi.mock("../src/features/withdraw/withdrawQuote", () => ({
  FEE_UNAVAILABLE_COPY: "",
  SwapFeeNote: () => null,
  useSwapSimulation: () => ({ status: "loading" }),
  withdrawalFeeDisplay: () => undefined,
}))
vi.mock("../src/features/withdraw/ethRecipientCheck", () => ({
  useEthRecipientHasCode: () => false,
}))
vi.mock("../src/features/withdraw/WithdrawalAssetPicker", () => ({
  WithdrawalAssetPicker: () => null,
}))
vi.mock("../src/ui/screening", () => ({
  ScreeningNotice: () => null,
  useScreenedAddress: () => ({ verdict: "clear", cleared: true, rescreen: vi.fn() }),
}))
vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn() }))
vi.mock("../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => false }))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  NumberedStepRow: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
}))

const { WithdrawMethodScreen } = await import("../src/features/withdraw/WithdrawMethodScreen")

const FACTORY = "0x1111111111111111111111111111111111111111"

function Probe() {
  return <output data-location>{useLocation().pathname}</output>
}

describe("WithdrawMethodScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const text = () => container.textContent ?? ""
  const options = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
  const location = () => container.querySelector("[data-location]")?.textContent
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!
  const click = (el: Element) => act(async () => (el as HTMLElement).click())
  const render = () =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/withdraw"]}>
          <Probe />
          <Routes>
            <Route path="/" element={null} />
            <Route path="/withdraw" element={<WithdrawMethodScreen />} />
            <Route path="/withdraw/*" element={null} />
          </Routes>
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    env.network = Network.SANDBOX
    env.tuple = () => Promise.resolve({ swapEscrowFactory: FACTORY })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("offers both methods and the how-to when the manifest names a swap escrow factory", async () => {
    await render()
    expect(options().map((o) => o.querySelector("b")?.textContent)).toEqual([
      "Withdraw to a fresh address",
      "Withdraw to an existing address",
    ])
    expect(options().map((o) => o.getAttribute("aria-checked"))).toEqual(["true", "false"])
    expect(text()).toContain("Fully private")
    expect(text()).toContain("Recommended")
    expect(text()).not.toContain("Wallet name (optional)")

    expect(text()).not.toContain("Open MetaMask")
    await click(button("Need a fresh address? See how to create one."))
    expect(text()).toContain("Open MetaMask and click the account name at the top.")
    await click(button("Rabby"))
    expect(text()).toContain("Open Rabby and click the address at the top.")
    expect(text()).not.toContain("Open MetaMask")
  })

  it("renders the existing form in place when the manifest has no factory", async () => {
    env.tuple = () => Promise.resolve({})
    await render()
    expect(options()).toHaveLength(0)
    expect(text()).toContain("Wallet name (optional)")
  })

  it("renders the existing form when the tuple cannot be read", async () => {
    env.tuple = () => Promise.reject(new Error("manifest down"))
    await render()
    expect(text()).toContain("Wallet name (optional)")
  })

  it("renders the existing form on a network without a swap stack, without a manifest", async () => {
    env.network = Network.TESTNET
    env.tuple = undefined
    await render()
    expect(text()).toContain("Wallet name (optional)")
  })

  it("shows the frame with no options while the tuple is pending", async () => {
    env.tuple = undefined
    await render()
    expect(text()).toContain("Select withdrawal method")
    expect(options()).toHaveLength(0)
    expect(text()).not.toContain("Wallet name (optional)")
  })

  it("backs out to the wallet home from the method step and from the in-place form", async () => {
    await render()
    await click(container.querySelector('button[aria-label="Back"]')!)
    expect(location()).toBe("/")

    env.tuple = () => Promise.resolve({})
    await act(async () => root.unmount())
    root = createRoot(container)
    await render()
    expect(text()).toContain("Wallet name (optional)")
    await click(container.querySelector('button[aria-label="Back"]')!)
    expect(location()).toBe("/")
  })

  it("continues to the fresh branch by default", async () => {
    await render()
    await click(button("Continue"))
    expect(location()).toBe("/withdraw/fresh")
  })

  it("continues to the existing form once that card is picked", async () => {
    await render()
    await click(options()[1])
    expect(options().map((o) => o.getAttribute("aria-checked"))).toEqual(["false", "true"])
    await click(button("Continue"))
    expect(location()).toBe("/withdraw/existing")
  })
})
