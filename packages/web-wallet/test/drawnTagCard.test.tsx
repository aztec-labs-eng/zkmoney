import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  open: null as null | { record: { account: string; tag: string }; stage: string },
  terms: null as null | { drawn?: boolean },
}))

vi.mock("react-router-dom", () => ({ useNavigate: () => h.navigate }))
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
}))
vi.mock("../src/features/onboarding/openRegistration", () => ({
  useOpenRegistration: () => h.open,
}))
vi.mock("../src/features/onboarding/registrationTerms", () => ({
  useRegistrationTerms: () => h.terms,
}))

const { DrawnTagCard } = await import("../src/features/onboarding/DrawnTagCard")

describe("DrawnTagCard", () => {
  let container: HTMLDivElement
  let root: Root
  const render = () => act(async () => root.render(<DrawnTagCard />))
  const reserved = { record: { account: "0xa", tag: "brisk-otter-42" }, stage: "reserved" }

  beforeEach(() => {
    vi.clearAllMocks()
    h.open = null
    h.terms = null
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("offers a name of the user's own while the drawn tag waits for its deposit", async () => {
    h.open = reserved
    h.terms = { drawn: true }
    await render()
    expect(container.textContent).toContain("@brisk-otter-42 was picked for you")
    await act(async () => container.querySelector("button")!.click())
    expect(h.navigate).toHaveBeenCalledWith("/claim?pick=1")
  })

  it("stays away for a chosen tag, and once the deposit is in", async () => {
    h.open = reserved
    h.terms = {}
    await render()
    expect(container.textContent).toBe("")
    h.terms = { drawn: true }
    h.open = { ...reserved, stage: "received" }
    await render()
    expect(container.textContent).toBe("")
  })
})
