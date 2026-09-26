/**
 * The fresh-address paste screen: the verdict card under the field, the screener as the only
 * gate on Continue, the modal opened with the checksummed recipient and the trimmed name, and
 * the back arrow to the method step.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress } from "viem"

const h = vi.hoisted(() => ({
  verdict: { kind: "idle" } as { kind: string },
  explorerUrl: undefined as string | undefined,
  screening: { verdict: { status: "compliant" } as { status: string }, cleared: true },
  fireEvent: vi.fn(),
  modal: vi.fn(),
}))

vi.mock("../src/config/env", () => ({ getConfig: () => ({ l1ChainId: 11155111, l1RpcUrl: "" }) }))
vi.mock("../src/config/oxideTuple", () => ({ l1PublicClient: () => ({}) }))
vi.mock("../src/dev/demoFlag", () => ({ isDemoMode: () => false }))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({ getWithdrawalStore: () => ({}) }))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  ContactStorage: { get: () => ({ getEntries: async () => [] }) },
}))
vi.mock("../src/features/withdraw/freshAddressCheck", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/withdraw/freshAddressCheck")>()),
  useFreshAddressVerdict: () => h.verdict,
  addressExplorerUrl: () => h.explorerUrl,
}))
vi.mock("../src/ui/screening", () => ({
  ScreeningNotice: ({ verdict }: { verdict: { status: string } | null }) => (
    <output data-screening>{verdict?.status ?? "none"}</output>
  ),
  useScreenedAddress: () => ({ ...h.screening, rescreen: vi.fn() }),
}))
vi.mock("../src/lib/analytics", () => ({ fireEvent: h.fireEvent }))
vi.mock("../src/features/withdraw/WithdrawFreshModal", () => ({
  WithdrawFreshModal: (props: {
    recipient: string
    walletName?: string
    onClose: () => void
    onDone: () => void
  }) => {
    h.modal(props)
    return (
      <div data-modal data-recipient={props.recipient} data-wallet-name={props.walletName ?? ""}>
        <button onClick={props.onDone}>modal done</button>
        <button onClick={props.onClose}>modal close</button>
      </div>
    )
  },
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: ({ name }: { name: string }) => <i data-icon={name} />,
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))

const { WithdrawFreshScreen } = await import("../src/features/withdraw/WithdrawFreshScreen")
const { FRESH_ADDRESS_VERDICT_COPY } = await import("../src/features/withdraw/freshAddressCheck")

function Probe() {
  return <output data-location>{useLocation().pathname}</output>
}

const LOWER = `0x${"ab".repeat(20)}`
const CHECKSUMMED = getAddress(LOWER)
const EXPLORER = `https://sepolia.etherscan.io/address/${CHECKSUMMED}`

function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

describe("WithdrawFreshScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const text = () => container.textContent ?? ""
  const inputs = () => Array.from(container.querySelectorAll("input")) as HTMLInputElement[]
  const addressInput = () => inputs()[0]
  const nameInput = () => inputs()[1]
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!
  const continueButton = () => button("Continue")
  const card = () => container.querySelector<HTMLElement>(".ww-withdraw-fresh__verdict")
  const modal = () => container.querySelector<HTMLElement>("[data-modal]")
  const click = (el: Element) => act(async () => (el as HTMLElement).click())
  const type = (input: HTMLInputElement, value: string) => act(async () => typeInto(input, value))
  const render = (state?: { recipient?: string; alias?: string }) =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={[{ pathname: "/withdraw/fresh", state }]}>
          <Probe />
          <WithdrawFreshScreen />
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    h.verdict = { kind: "idle" }
    h.explorerUrl = EXPLORER
    h.screening = { verdict: { status: "compliant" }, cleared: true }
    h.fireEvent.mockClear()
    h.modal.mockClear()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("opens with both fields empty, Continue disabled, and the funnel event fired", async () => {
    await render()
    expect(addressInput().placeholder).toBe("0x")
    expect(addressInput().value).toBe("")
    expect(nameInput().placeholder).toBe("e.g. Ghost in mempool")
    expect(continueButton().disabled).toBe(true)
    expect(card()).toBeNull()
    expect(text()).not.toContain("Connect your wallet")
    expect(h.fireEvent).toHaveBeenCalledWith("withdraw_opened")
  })

  it("shows the quiet checking line while the verdict is pending", async () => {
    h.verdict = { kind: "checking" }
    await render()
    await type(addressInput(), LOWER)
    expect(text()).toContain("Checking address history…")
    expect(card()).toBeNull()
  })

  it("renders the success card with the Etherscan link for a fresh address", async () => {
    h.verdict = { kind: "fresh" }
    await render()
    await type(addressInput(), LOWER)
    const el = card()!
    expect(el.classList.contains("ww-withdraw-fresh__verdict--success")).toBe(true)
    expect(el.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("shield-check")
    expect(el.textContent).toContain(FRESH_ADDRESS_VERDICT_COPY.fresh.title)
    expect(el.textContent).toContain(FRESH_ADDRESS_VERDICT_COPY.fresh.body)
    expect(el.textContent).toContain("Want to check the address's onchain history?")
    const link = el.querySelector("a")!
    expect(link.getAttribute("href")).toBe(EXPLORER)
    expect(link.getAttribute("target")).toBe("_blank")
    expect(link.getAttribute("rel")).toBe("noreferrer")
    expect(link.textContent).toContain("Open Etherscan")
    expect(link.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("share-box")
    expect(continueButton().disabled).toBe(false)
  })

  it("renders an error verdict's copy without blocking Continue", async () => {
    h.verdict = { kind: "contract" }
    await render()
    await type(addressInput(), LOWER)
    const el = card()!
    expect(el.classList.contains("ww-withdraw-fresh__verdict--error")).toBe(true)
    expect(el.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("alert-triangle")
    expect(el.textContent).toContain(FRESH_ADDRESS_VERDICT_COPY.contract.title)
    expect(el.textContent).toContain(FRESH_ADDRESS_VERDICT_COPY.contract.body)
    expect(continueButton().disabled).toBe(false)
  })

  it("omits the Etherscan line on an L1 without an explorer", async () => {
    h.verdict = { kind: "history" }
    h.explorerUrl = undefined
    await render()
    await type(addressInput(), LOWER)
    const el = card()!
    expect(el.classList.contains("ww-withdraw-fresh__verdict--warning")).toBe(true)
    expect(el.querySelector("a")).toBeNull()
    expect(el.textContent).not.toContain("Etherscan")
  })

  it("keeps Continue disabled while the screener blocks the address", async () => {
    h.verdict = { kind: "fresh" }
    h.screening = { verdict: { status: "blocked" }, cleared: false }
    await render()
    await type(addressInput(), LOWER)
    expect(card()).not.toBeNull()
    expect(container.querySelector("[data-screening]")?.textContent).toBe("blocked")
    expect(continueButton().disabled).toBe(true)
  })

  it("opens the modal with the checksummed recipient and the trimmed name", async () => {
    h.verdict = { kind: "fresh" }
    await render()
    await type(addressInput(), LOWER)
    await type(nameInput(), "  Ghost in mempool  ")
    expect(modal()).toBeNull()
    await click(continueButton())
    expect(modal()?.getAttribute("data-recipient")).toBe(CHECKSUMMED)
    expect(modal()?.getAttribute("data-wallet-name")).toBe("Ghost in mempool")

    await click(button("modal close"))
    expect(modal()).toBeNull()
    expect(addressInput().value).toBe(LOWER)
    expect(nameInput().value).toBe("  Ghost in mempool  ")

    await click(continueButton())
    await click(button("modal done"))
    expect(modal()).toBeNull()
    expect(addressInput().value).toBe("")
    expect(nameInput().value).toBe("")
  })

  it("passes no name when the field is blank", async () => {
    h.verdict = { kind: "fresh" }
    await render()
    await type(addressInput(), LOWER)
    await type(nameInput(), "   ")
    await click(continueButton())
    const props = h.modal.mock.lastCall?.[0] as { recipient: string; walletName?: string }
    expect(props.recipient).toBe(CHECKSUMMED)
    expect(props.walletName).toBeUndefined()
  })

  it("clears the field from the clear button", async () => {
    h.verdict = { kind: "fresh" }
    await render()
    expect(button("Paste ")).toBeDefined()
    await type(addressInput(), LOWER)
    const clear = container.querySelector<HTMLButtonElement>('[aria-label="Clear address"]')!
    await click(clear)
    expect(addressInput().value).toBe("")
    expect(container.querySelector('[aria-label="Clear address"]')).toBeNull()
  })

  it("backs out to the method step", async () => {
    await render()
    await click(container.querySelector('button[aria-label="Back"]')!)
    expect(container.querySelector("[data-location]")?.textContent).toBe("/withdraw")
  })

  it("prefills both fields from the route state", async () => {
    h.verdict = { kind: "fresh" }
    await render({ recipient: CHECKSUMMED, alias: "Ghost" })
    expect(addressInput().value).toBe(CHECKSUMMED)
    expect(nameInput().value).toBe("Ghost")
    expect(card()).not.toBeNull()
    expect(continueButton().disabled).toBe(false)
  })
})
