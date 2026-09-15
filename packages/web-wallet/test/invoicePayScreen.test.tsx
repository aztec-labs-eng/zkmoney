import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  account: { obsidionAccount: undefined as unknown, accountExists: true as boolean | undefined, retryUnlock: vi.fn() },
  deps: undefined as unknown,
  unlock: vi.fn(),
  wallet: { deriveAccountAddress: vi.fn(async (): Promise<{ toString(): string }> => ({ toString: () => "payer" })) },
  read: vi.fn(),
  check: vi.fn(),
  pay: vi.fn(),
}))
vi.mock("@obsidion/front-core", () => ({
  useAccountContext: () => state.account,
  useAztecContext: () => ({ obsidionWallet: state.wallet }),
}))
vi.mock("@obsidion/sdk", () => ({
  decodeInvoicePayment: () => ({
    show: {
      payeeDomain: "supplier.example",
      destination: { iban: "GB1234" },
      invoiced: { value: "42.00", currency: "GBP" },
      deposit: { amount: "55", currency: "usdc", chain: "ethereum" },
    },
    network: { name: "sandbox" },
  }),
}))
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    isLoading,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    isLoading?: boolean
    onClick: () => void
  }) => (
    <button disabled={isDisabled || isLoading} onClick={onClick}>
      {title}
    </button>
  ),
  ScreenNavBar: () => null,
  Spinner: () => <span>Loading</span>,
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => ({ unlock: state.unlock }) }))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => state.deps }))
vi.mock("../src/features/invoice/invoicePayFlow", () => ({
  readHandoff: state.read,
  resolveHandoff: async (link: unknown) => link,
  checkHandoffLocally: state.check,
  payInvoiceFromLink: state.pay,
  assertSameNetwork: vi.fn(),
  InvoiceLinkRefused: class extends Error {},
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/ui/hooks", () => ({
  useProvingOutcome: () => ({ start: vi.fn(), updateStage: vi.fn(), finish: vi.fn() }),
  useAsyncAction: () => ({ busy: false, run: (fn: () => Promise<void>) => fn() }),
}))
vi.mock("../src/features/invoice/StageProgress", () => ({ StageProgress: () => <span>Sending</span> }))

import { InvoicePayScreen } from "../src/features/invoice/InvoicePayScreen"

let container: HTMLDivElement
let root: Root
const invoicePath = "/invoice-pay#payment-fragment"
const button = (label: string) => Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!
const click = async (element: HTMLElement) => act(async () => element.click())

function Enter() {
  const { state: locationState } = useLocation()
  return <span>Return to {locationState?.next}</span>
}
async function render() {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[invoicePath]}>
        <Routes>
          <Route path="/invoice-pay" element={<InvoicePayScreen />} />
          <Route path="/enter" element={<Enter />} />
        </Routes>
      </MemoryRouter>,
    ),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  state.account.obsidionAccount = undefined
  state.account.accountExists = true
  state.deps = undefined
  state.unlock.mockResolvedValue(undefined)
  state.account.retryUnlock.mockResolvedValue(undefined)
  state.read.mockResolvedValue({ invoice: {}, payout: {} })
  state.check.mockResolvedValue("deposit")
  state.pay.mockResolvedValue({ txHash: "0xabc", escrowAddress: "escrow" })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("invoice payment page", () => {
  it("shows the invoice, unlocks, then asks the payer to approve the payment", async () => {
    await render()
    expect(container.textContent).toContain("GBP 42.00")
    expect(state.unlock).not.toHaveBeenCalled()
    await click(button("Continue with passkey"))
    expect(state.unlock).toHaveBeenCalledTimes(1)
    expect(state.account.retryUnlock).toHaveBeenCalledTimes(1)
    expect(state.pay).not.toHaveBeenCalled()
    state.account.obsidionAccount = {}
    state.deps = {}
    await render()
    const payButton = button("Pay this invoice")
    await act(async () => {
      payButton.click()
      payButton.click()
    })
    expect(state.pay).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("0xabc")
  })

  it("keeps the complete fragment when sending a fresh browser to passkey entry", async () => {
    state.account.accountExists = false
    await render()
    await click(button("Continue with passkey"))
    expect(container.textContent).toContain(`Return to ${invoicePath}`)
    expect(state.unlock).not.toHaveBeenCalled()
  })

  it("shows a reported transaction without offering to pay again", async () => {
    state.read.mockResolvedValue({ sent: { txHash: "0xalready", escrowAddress: "escrow" } })
    await render()
    expect(container.textContent).toContain("0xalready")
    expect(container.querySelector("button")).toBeNull()
    expect(state.pay).not.toHaveBeenCalled()
  })
})
