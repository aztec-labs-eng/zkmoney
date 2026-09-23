/**
 * On the send-to-an-address form, connecting an L1 wallet is a pick: the recipient row fills
 * itself, and a recipient the user already typed or arrived with survives the connect. The
 * fresh-address form deliberately does not fill — a wallet you can connect is one you already use.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const l1 = vi.hoisted(() => ({
  account: null as string | null,
  accounts: [] as string[],
  walletName: null as string | null,
  connect: vi.fn(),
  disconnect: vi.fn(),
  selectAccount: vi.fn(),
  switchAccount: vi.fn(),
}))

vi.mock("../src/features/deposit/l1Wallet", () => ({ useL1Wallet: () => l1 }))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  ContactStorage: { get: () => ({ getEntries: async () => [] }) },
  useBalance: () => ({ walletAsset: null }),
}))
vi.mock("../src/features/withdraw/useWithdrawals", () => ({
  useWithdrawals: () => ({ records: [] }),
}))
vi.mock("../src/features/withdraw/WithdrawToWalletModal", () => ({
  WithdrawToWalletModal: () => null,
}))
vi.mock("../src/ui/screens/WithdrawalDetailModal", () => ({ WithdrawalDetailModal: () => null }))
vi.mock("../src/ui/screening", () => ({
  ScreeningNotice: () => null,
  useScreenedAddress: () => ({ verdict: "clear", cleared: true, rescreen: vi.fn() }),
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ l1ChainId: 11155111, l1RpcUrl: "" }) }))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: () => Promise.resolve({ swapEscrowFactory: "0x" + "11".repeat(20) }),
  l1PublicClient: () => ({
    getBalance: async () => 0n,
    getTransactionCount: async () => 0,
    getCode: async () => undefined,
  }),
}))
vi.mock("../src/features/withdraw/withdrawQuote", () => ({
  FEE_UNAVAILABLE_COPY: "",
  SwapFeeNote: () => null,
  useSwapSimulation: () => ({ status: "idle" }),
  withdrawalFeeDisplay: () => undefined,
}))
vi.mock("../src/features/withdraw/ethRecipientCheck", () => ({
  useEthRecipientHasCode: () => false,
}))
vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn() }))
vi.mock("../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => false }))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: () => null,
}))

const { WithdrawScreen } = await import("../src/features/withdraw/WithdrawScreen")
const { withdrawMethod } = await import("../src/features/withdraw/withdrawMethods")
const ADDRESS_METHOD = withdrawMethod("address")!

const ADDRESS = "0x1111111111111111111111111111111111111111"
const TYPED = "0x2222222222222222222222222222222222222222"

function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

describe("WithdrawScreen — connected wallet fills the address row", () => {
  let container: HTMLDivElement
  let root: Root

  const inputs = () => Array.from(container.querySelectorAll("input")) as HTMLInputElement[]
  const nameInput = () => inputs()[0]
  const addressInput = () => inputs()[1]
  const renderMethod = (method: typeof ADDRESS_METHOD) =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <WithdrawScreen method={method} />
        </MemoryRouter>,
      )
    })
  const render = () => renderMethod(ADDRESS_METHOD)

  beforeEach(async () => {
    l1.account = null
    l1.accounts = []
    l1.walletName = null
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await render()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("fills the address and wallet name once the wallet connects", async () => {
    expect(addressInput().value).toBe("")
    l1.account = ADDRESS
    l1.walletName = "Rainbow"
    await render()
    expect(addressInput().value).toBe(ADDRESS)
    expect(nameInput().value).toBe("Rainbow")
  })

  it("offers the wallet on the fresh form but never assumes it", async () => {
    // A wallet you can connect is one you already use, so there it is a pick, not a default.
    l1.account = ADDRESS
    l1.walletName = "Rainbow"
    await renderMethod(withdrawMethod("fresh")!)

    expect(addressInput().value).toBe("")
    expect(container.textContent).toContain("Connect your wallet")
  })

  it("leaves an address the user typed alone", async () => {
    await act(async () => typeInto(addressInput(), TYPED))
    l1.account = ADDRESS
    l1.walletName = "Rainbow"
    await render()
    expect(addressInput().value).toBe(TYPED)
  })
})
