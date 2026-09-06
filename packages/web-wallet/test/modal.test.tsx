import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
}))

const { Modal } = await import("../src/ui/Modal")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe("Modal", () => {
  let container: HTMLDivElement
  let root: Root
  let opener: HTMLButtonElement

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { this.open = true })
    vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { this.open = false })
    opener = document.createElement("button")
    document.body.appendChild(opener)
    opener.focus()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    opener.remove()
    vi.restoreAllMocks()
  })

  const dialog = () => container.querySelector<HTMLElement>('[role="dialog"]')!
  const key = (init: KeyboardEventInit) =>
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
      )
    })

  async function render(node: React.ReactElement) {
    await act(async () => root.render(node))
  }

  it("is named, takes focus on open, and hands it back on close", async () => {
    await render(
      <Modal variant="create" label="Claim your payment" onClose={() => {}}>
        <button>Accept</button>
      </Modal>,
    )
    expect(dialog().getAttribute("aria-label")).toBe("Claim your payment")
    expect(dialog().getAttribute("aria-modal")).toBe("true")
    expect(document.activeElement).toBe(container.querySelector(".ww-modal"))

    await act(async () => root.render(<div />))
    expect(document.activeElement).toBe(opener)
  })

  it("falls back to the title for its name", async () => {
    await render(
      <Modal title="Send" onClose={() => {}}>
        <span>body</span>
      </Modal>,
    )
    expect(dialog().getAttribute("aria-label")).toBe("Send")
  })

  it("keeps Tab inside the sheet in both directions", async () => {
    await render(
      <Modal variant="create" label="Two" onClose={() => {}}>
        <button>First</button>
        <button>Last</button>
      </Modal>,
    )
    const [close, first, last] = [...container.querySelectorAll("button")]
    expect(close.getAttribute("aria-label")).toBe("Close")

    // Shift+Tab from the container (initial focus) wraps to the last control.
    key({ key: "Tab", shiftKey: true })
    expect(document.activeElement).toBe(last)

    key({ key: "Tab" })
    expect(document.activeElement).toBe(close)

    key({ key: "Tab", shiftKey: true })
    expect(document.activeElement).toBe(last)

    // Mid-sheet moves are the browser's own; the trap only wraps at the edges.
    first.focus()
    key({ key: "Tab" })
    expect(document.activeElement).toBe(first)
  })

  it("Escape closes only when the sheet is closable", async () => {
    const onClose = vi.fn()
    await render(
      <Modal variant="create" label="Closable" onClose={onClose}>
        <button>Ok</button>
      </Modal>,
    )
    key({ key: "Escape" })
    expect(onClose).toHaveBeenCalledOnce()

    await render(
      <Modal variant="create" label="Locked">
        <button>Cancel</button>
      </Modal>,
    )
    key({ key: "Escape" })
    expect(dialog().getAttribute("aria-label")).toBe("Locked")
    expect(onClose).toHaveBeenCalledOnce()
  })
})
