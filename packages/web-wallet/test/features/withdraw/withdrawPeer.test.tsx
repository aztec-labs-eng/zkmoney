/**
 * The Peer sheet: the address comes from Peer, is screened, and reaches the withdraw modal narrowed
 * to USDC. Nothing is kept as a contact.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const RECIPIENT = "0x1111111111111111111111111111111111111111"
const modal = vi.hoisted(() => vi.fn())
const screening = vi.hoisted(() => ({ cleared: true }))
const fireEvent = vi.hoisted(() => vi.fn())
vi.mock("../../../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fireEvent,
}))
vi.mock("../../../src/ui/screening", () => ({
  ScreeningNotice: () => <output data-screening />,
  useScreenedAddress: () => ({ verdict: null, cleared: screening.cleared, rescreen: vi.fn() }),
}))
vi.mock("../../../src/features/withdraw/WithdrawToWalletModal/WithdrawToWalletModal", () => ({
  WithdrawToWalletModal: (props: object) => {
    modal(props)
    return <p data-modal />
  },
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  NumberedStepRow: ({ children }: { children?: React.ReactNode }) => <p>{children}</p>,
  TopNavIconButton: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    onClick?: () => void
  }) => (
    <button type="button" disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))

const { WithdrawPeerScreen } = await import(
  "../../../src/features/withdraw/WithdrawPeerScreen/WithdrawPeerScreen"
)
const { default: copy } = await import(
  "../../../src/features/withdraw/WithdrawPeerScreen/WithdrawPeerScreen.copy"
)

describe("WithdrawPeerScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const text = () => container.textContent ?? ""
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!
  const input = () => container.querySelector<HTMLInputElement>("input[aria-label]")!
  const click = (el: Element) => act(async () => (el as HTMLElement).click())
  const type = (value: string) =>
    act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(input(), value)
      input().dispatchEvent(new Event("input", { bubbles: true }))
    })
  const render = () =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/withdraw/peer"]}>
          <WithdrawPeerScreen />
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    screening.cleared = true
    modal.mockClear()
    fireEvent.mockClear()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("links to Peer's sell page and reports the open", async () => {
    await render()
    expect(container.querySelector("a")!.getAttribute("href")).toBe("https://app.peer.xyz/sell")
    expect(fireEvent).toHaveBeenCalledWith("withdraw_opened", { method: "peer" })
  })

  it("opens the modal on a pasted address, narrowed to USDC", async () => {
    await render()
    await type("nope")
    expect(text()).toContain(copy.notAnAddress)
    expect(button(copy.continue).disabled).toBe(true)
    await type(RECIPIENT)
    await click(button(copy.continue))
    expect(modal).toHaveBeenLastCalledWith(
      expect.objectContaining({
        recipient: RECIPIENT,
        walletName: copy.walletName,
        receiveAsset: "USDC",
        receiveAssets: ["USDC"],
      }),
    )
  })

  it("holds Continue until screening clears the address", async () => {
    screening.cleared = false
    await render()
    await type(RECIPIENT)
    expect(container.querySelector("[data-screening]")).not.toBeNull()
    expect(button(copy.continue).disabled).toBe(true)
  })
})
