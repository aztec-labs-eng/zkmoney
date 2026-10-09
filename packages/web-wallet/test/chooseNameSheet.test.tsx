import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  choose: vi.fn(async () => {}),
  status: "available" as string,
}))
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
    grantValid: false,
    grantBound: false,
  }),
}))
const account = {}
const wallet = {}
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ obsidionAccount: account }),
  useAztecContext: () => ({ obsidionWallet: wallet }),
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  Spinner: () => null,
  TopNavIconButton: ({ onClick }: { onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      x
    </button>
  ),
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button type="button" disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))

const { ChooseNameSheet } = await import("../src/features/onboarding/ChooseNameSheet")

describe("ChooseNameSheet", () => {
  let container: HTMLDivElement
  let root: Root
  const onClose = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    h.status = "available"
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  const render = (path = "/deposit") =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <ChooseNameSheet tag="brave-otter-42" onClose={onClose} />
        </MemoryRouter>,
      )
    })
  const type = (value: string) =>
    act(async () => {
      const input = document.querySelector<HTMLInputElement>("input[aria-label='Your name']")!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === text)!

  it("offers the Pay route for an available name and claims it", async () => {
    await render("/settings")
    expect(button("Add $5 to my deposit").disabled).toBe(true)
    await type("river")
    expect(document.body.textContent).toContain("@river is available")
    expect(document.body.textContent).toContain("Pay$5")
    expect(document.body.textContent).not.toContain("Invite a friend")
    expect(document.body.textContent).not.toContain("Used zk.money before")
    await act(async () => button("Add $5 to my deposit").click())
    expect(h.choose).toHaveBeenCalledWith("river", account, wallet)
    expect(onClose).toHaveBeenCalledOnce()
    expect(h.navigate).toHaveBeenCalledWith("/deposit")
  })

  it("shows the refusal for a held name and keeps the drawn tag on Keep", async () => {
    h.status = "reserved"
    await render()
    await type("river")
    expect(document.body.textContent).toContain("@river is being claimed by someone else.")
    expect(button("Add $5 to my deposit").disabled).toBe(true)
    await act(async () => button("Keep @brave-otter-42").click())
    expect(onClose).toHaveBeenCalledOnce()
    expect(h.choose).not.toHaveBeenCalled()
  })

  it("says why a claim failed and stays open", async () => {
    h.choose.mockRejectedValueOnce(new Error("The name was taken."))
    await render()
    await type("river")
    await act(async () => button("Add $5 to my deposit").click())
    expect(document.body.textContent).toContain("The name was taken.")
    expect(onClose).not.toHaveBeenCalled()
  })
})
