/** The paylink explainer on Payments. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const navigate = vi.hoisted(() => vi.fn())
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("@obsidion/front-core", () => ({ useContactsDirectory: () => ({ contacts: [] }) }))
const allowance = vi.hoisted(() => ({ deps: undefined as object | undefined, check: vi.fn() }))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => allowance.deps }))
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({ voucherAvailable: allowance.check }))

vi.mock("../src/features/requests/PaymentRequestsSummary", () => ({
  PaymentRequestsSummary: () => null,
}))

const { PaymentsScreen } = await import("../src/features/payments/PaymentsScreen")

const TITLE = "Send funds via paylink"
const SUBTITLE = "Pay anyone, no account needed. They claim to zk.money or any ETH address."

describe("PaymentsScreen paylink explainer", () => {
  let container: HTMLDivElement
  let root: Root

  const click = (text: string) =>
    act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!.click(),
    )
  const checkbox = () => container.querySelector<HTMLInputElement>("input[type='checkbox']")
  const render = () =>
    act(async () =>
      root.render(
        <MemoryRouter>
          <PaymentsScreen />
        </MemoryRouter>,
      ),
    )

  beforeEach(async () => {
    vi.clearAllMocks()
    allowance.deps = undefined
    allowance.check.mockReset()
    localStorage.clear()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await render()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("opens the request sheet independently of the send explanation", async () => {
    expect(container.textContent).toContain("Payments")
    await click("Request via link")
    expect(navigate).toHaveBeenCalledWith("/requests/new")
    expect(container.querySelector("dialog")).toBeNull()
  })

  it("never swaps the paylink copy while the allowance read is in flight", async () => {
    let settle!: (ok: boolean) => void
    allowance.check.mockReturnValue(new Promise((resolve) => (settle = resolve)))
    allowance.deps = {}
    await render()

    // StableCopy keeps every wording in the layout; the shown one is the only one not aria-hidden.
    const shown = (root: Element | null) =>
      [...(root?.querySelectorAll<HTMLElement>('span[style*="grid-area"]') ?? [])].filter(
        (s) => !s.getAttribute("aria-hidden"),
      )
    const line = () => container.querySelector(".ww-send-option__text")
    expect(shown(line())).toHaveLength(0)
    await click("Send via Paylink")
    const lead = () => container.querySelector(".ww-paylink-info__lead")
    expect(shown(lead())).toHaveLength(0)
    const leadHeightBox = lead()!.querySelector("span")!
    expect(leadHeightBox.children).toHaveLength(2)

    await act(async () => settle(true))
    expect(shown(line()).map((s) => s.textContent)).toEqual([
      "Pay anyone, no account needed. They claim to zk.money or any ETH address.",
    ])
    expect(shown(lead())[0]?.textContent).toContain("no zk.money account needed")
    expect(lead()!.querySelector("span")).toBe(leadHeightBox)
  })

  it("fronts the first paylink send until Got it is pressed with the box checked", async () => {
    expect(container.textContent).toContain(SUBTITLE)
    await click("Send via Paylink")
    expect(container.textContent).toContain(TITLE)
    expect(container.querySelector(".ww-paylink-info__lead")?.textContent).toContain(
      "no zk.money account needed",
    )
    expect(checkbox()!.checked).toBe(true)
    await act(async () => checkbox()!.click())
    await click("Got it!")
    expect(navigate).toHaveBeenLastCalledWith("/links/new")

    navigate.mockClear()
    await click("Send via Paylink")
    expect(navigate).not.toHaveBeenCalled()
    await click("Got it!")
    expect(navigate).toHaveBeenLastCalledWith("/links/new")
    expect(container.textContent).toContain(SUBTITLE)

    navigate.mockClear()
    await click("Send via Paylink")
    expect(navigate).toHaveBeenLastCalledWith("/links/new")
  })
})
