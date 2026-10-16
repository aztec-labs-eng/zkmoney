import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress } from "viem"

type ModalProps = {
  recipient: string | null
  walletName?: string
  entryFields?: ReactNode
  onClose(): void
  onDone(): void
}

const h = vi.hoisted(() => ({
  verdict: { kind: "idle" } as { kind: string },
  explorerUrl: undefined as string | undefined,
  hook: vi.fn(),
  fireEvent: vi.fn(),
  modal: vi.fn(),
}))

vi.mock("../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../src/config/oxideTuple", () => ({ l1PublicClient: () => ({}) }))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({ getWithdrawalStore: () => ({}) }))
vi.mock("../src/features/withdraw/freshAddressCheck", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/withdraw/freshAddressCheck")>()),
  useFreshAddressVerdict: (address: unknown) => (h.hook(address), h.verdict),
}))
vi.mock("../src/ui/detailRows", () => ({ l1AddressUrl: () => h.explorerUrl }))
vi.mock("../src/lib/analytics", () => ({ fireEvent: h.fireEvent }))
vi.mock("../src/features/withdraw/WithdrawFreshModal", () => ({
  WithdrawFreshModal: (props: ModalProps) => {
    h.modal(props)
    return <div data-modal>{props.entryFields}</div>
  },
}))
vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/web-ds")>()),
  Icon: ({ name }: { name: string }) => <i data-icon={name} />,
}))

const { WithdrawFreshScreen } = await import("../src/features/withdraw/WithdrawFreshScreen")
const { FRESH_ADDRESS_VERDICT_COPY } = await import("../src/features/withdraw/freshAddressCheck")
const Probe = () => <output data-location>{useLocation().pathname}</output>
const LOWER = `0x${"ab".repeat(20)}`
const CHECKSUMMED = getAddress(LOWER)
const EXPLORER = `https://sepolia.etherscan.io/address/${CHECKSUMMED}`

describe("WithdrawFreshScreen", () => {
  let container: HTMLDivElement
  let root: Root
  const inputs = () => Array.from(container.querySelectorAll("input"))
  const card = () => container.querySelector<HTMLElement>("[role=status]")
  const modalProps = () => h.modal.mock.lastCall?.[0] as ModalProps
  const type = (input: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  const render = () =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/withdraw/fresh"]}>
          <Probe />
          <WithdrawFreshScreen />
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    h.verdict = { kind: "idle" }
    h.explorerUrl = undefined
    vi.clearAllMocks()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("opens the sheet with empty destination fields and no separate page panel", async () => {
    await render()
    expect(inputs()[0].placeholder).toBe("0x")
    expect(inputs()[1].placeholder).toBe("e.g. Ghost in mempool")
    expect(modalProps().recipient).toBeNull()
    expect(container.querySelector(".ww-panel")).toBeNull()
    expect(card()).toBeNull()
    expect(container.textContent).not.toContain("Connect your wallet")
    expect(h.fireEvent).toHaveBeenCalledWith("withdraw_opened", { method: "fresh" })
  })

  it.each<[keyof typeof FRESH_ADDRESS_VERDICT_COPY, string, string | undefined]>([
    ["fresh", "success", EXPLORER],
    ["contract", "error", EXPLORER],
    ["history", "warning", undefined],
  ])(
    "keeps the %s verdict advisory while passing the destination to the priced sheet",
    async (kind, tone, explorer) => {
      h.verdict = { kind }
      h.explorerUrl = explorer
      await render()
      await type(inputs()[0], LOWER)
      const el = card()!
      expect(el.dataset.tone).toBe(tone)
      expect(el.textContent).toContain(FRESH_ADDRESS_VERDICT_COPY[kind].title)
      expect(el.querySelector("a")?.getAttribute("href")).toBe(explorer)
      expect(el.querySelector("a")?.getAttribute("rel")).toBe(explorer && "noreferrer")
      expect(modalProps().recipient).toBe(CHECKSUMMED)
    },
  )

  it("keeps an invalid destination out of the priced sheet", async () => {
    await render()
    await type(inputs()[0], "not an address")
    expect(modalProps().recipient).toBeNull()
  })

  it("normalizes the recipient and trims the optional name", async () => {
    await render()
    await type(inputs()[0], LOWER)
    await type(inputs()[1], "   ")
    expect(h.hook).toHaveBeenLastCalledWith(CHECKSUMMED)
    expect(modalProps()).toMatchObject({ recipient: CHECKSUMMED, walletName: undefined })
    await type(inputs()[1], "  Ghost in mempool  ")
    expect(modalProps().walletName).toBe("Ghost in mempool")
  })

  it("closes to the method picker and returns home after handoff", async () => {
    await render()
    await act(async () => modalProps().onClose())
    expect(container.querySelector("[data-location]")?.textContent).toBe("/withdraw")
    await act(async () => modalProps().onDone())
    expect(container.querySelector("[data-location]")?.textContent).toBe("/")
  })
})
