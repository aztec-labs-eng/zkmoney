import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ navigate: vi.fn(), choose: vi.fn(async () => {}), status: "" }))
const [account, wallet] = [{}, {}]
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => h.navigate,
}))
vi.mock("../src/features/onboarding/chooseOwnName", () => ({ chooseOwnName: h.choose }))
vi.mock("../src/features/onboarding/nameAvailability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/onboarding/nameAvailability")>()),
  useNameAvailability: (_typed: string, enabled: boolean) => ({
    status: enabled ? h.status : "unknown",
    checking: false,
  }),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ obsidionAccount: account }),
  useAztecContext: () => ({ obsidionWallet: wallet }),
}))
vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/web-ds")>()),
  PrimaryGradientButton: (p: { title: string; onClick?: () => void; isDisabled?: boolean }) => (
    <button type="button" disabled={p.isDisabled} onClick={p.onClick}>
      {p.title}
    </button>
  ),
}))

const { ChooseNameSheet } = await import("../src/features/onboarding/ChooseNameSheet")

describe("ChooseNameSheet", () => {
  let container: HTMLDivElement
  let root: Root
  const onClose = vi.fn()
  const text = () => document.body.textContent
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === label)!
  const pay = () => button("Add $5 to my deposit")

  const open = async (path = "/deposit") => {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <ChooseNameSheet tag="brave-otter-42" onClose={onClose} />
        </MemoryRouter>,
      ),
    )
    expect(pay().disabled).toBe(true)
    await act(async () => {
      const input = document.querySelector<HTMLInputElement>("input[aria-label='Your name']")!
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setValue.call(input, "river")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    h.status = "available"
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("offers only the Pay route for an available name, claims it and goes to Deposit", async () => {
    await open("/settings")
    expect(text()).toContain("@river is available")
    expect(text()).toContain("Pay$5")
    expect(text()).not.toMatch(/Invite a friend|Used zk.money before/)
    await act(async () => pay().click())
    expect(h.choose).toHaveBeenCalledWith("river", account, wallet)
    expect(onClose).toHaveBeenCalledOnce()
    expect(h.navigate).toHaveBeenCalledWith("/deposit")
  })

  it("shows the refusal for a held name, and Keep closes with the drawn tag", async () => {
    h.status = "reserved"
    await open()
    expect(text()).toContain("@river is being claimed by someone else.")
    expect(pay().disabled).toBe(true)
    await act(async () => button("Keep @brave-otter-42").click())
    expect(onClose).toHaveBeenCalledOnce()
    expect(h.choose).not.toHaveBeenCalled()
  })

  it("says why a claim failed and stays open", async () => {
    h.choose.mockRejectedValueOnce(new Error("The name was taken."))
    await open()
    await act(async () => pay().click())
    expect(text()).toContain("The name was taken.")
    expect(onClose).not.toHaveBeenCalled()
  })
})
