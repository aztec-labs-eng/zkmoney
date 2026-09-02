import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  DepositTermsRows,
  REGISTRATION_FEE_HINT,
} from "../src/features/onboarding/steps/DepositTermsRows"

const terms = {
  minimum: 10n * 10n ** 18n,
  fee: 5n * 10n ** 18n,
  tokenSymbol: "DAI",
  tokenDecimals: 18,
}

let container: HTMLDivElement
let root: Root
const parentKeyDown = vi.fn()

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  parentKeyDown.mockClear()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render(free: boolean) {
  act(() =>
    root.render(
      <div onKeyDown={parentKeyDown}>
        <DepositTermsRows {...terms} free={free} />
      </div>,
    ),
  )
}

function hintButton(): HTMLButtonElement {
  return container.querySelector("button")!
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

function escape(el: Element) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  })
}

describe("DepositTermsRows registration fee hint", () => {
  it("is closed by default with an accessible button on the fee row only", () => {
    render(false)
    expect(container.querySelectorAll("button")).toHaveLength(1)
    const button = hintButton()
    expect(button.getAttribute("aria-expanded")).toBe("false")
    expect(button.hasAttribute("aria-controls")).toBe(false)
    const name = button
      .getAttribute("aria-labelledby")!
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent?.trim())
      .join(" ")
    expect(name).toBe("About Tag price")
    expect(container.textContent).not.toContain(REGISTRATION_FEE_HINT)
    expect(container.textContent).toContain("5 DAI")
  })

  it("opens on click, links the text, and closes on Escape without leaking it", () => {
    render(false)
    const button = hintButton()
    click(button)
    expect(button.getAttribute("aria-expanded")).toBe("true")
    const hint = document.getElementById(button.getAttribute("aria-controls")!)
    expect(hint?.textContent).toBe(REGISTRATION_FEE_HINT)
    escape(button)
    expect(button.getAttribute("aria-expanded")).toBe("false")
    expect(container.textContent).not.toContain(REGISTRATION_FEE_HINT)
    expect(parentKeyDown).not.toHaveBeenCalled()
  })

  it("lets Escape bubble when the hint is closed", () => {
    render(false)
    escape(hintButton())
    expect(parentKeyDown).toHaveBeenCalledTimes(1)
  })

  it("toggles closed on a second click", () => {
    render(false)
    const button = hintButton()
    click(button)
    click(button)
    expect(button.getAttribute("aria-expanded")).toBe("false")
  })

  it("keeps the hint beside a waived fee", () => {
    render(true)
    expect(container.textContent).toContain("Waived")
    click(hintButton())
    expect(container.textContent).toContain(REGISTRATION_FEE_HINT)
  })
})
