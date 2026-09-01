import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
}))

const { SupportIdModal } = await import("../src/ui/SupportIdModal")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const BASE = "00000000-0000-0000-0000-000000000000"

describe("SupportIdModal", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    localStorage.setItem("zkm_bid", BASE)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    localStorage.removeItem("zkm_bid")
  })

  async function render() {
    await act(async () => root.render(<SupportIdModal onClose={() => {}} />))
  }

  it("shows the raw base id, not a derived wire id", async () => {
    await render()
    expect(container.querySelector("code")!.textContent).toBe(BASE)
  })

  it("Copy puts exactly the base id on the clipboard and confirms", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    try {
      await render()
      const button = [...container.querySelectorAll("button")].find(
        (b) => b.textContent === "Copy ID",
      )!
      await act(async () => button.click())
      expect(writeText).toHaveBeenCalledTimes(1)
      expect(writeText).toHaveBeenCalledWith(BASE)
      expect(button.textContent).toBe("Copied")
    } finally {
      Reflect.deleteProperty(navigator, "clipboard")
    }
  })
})
