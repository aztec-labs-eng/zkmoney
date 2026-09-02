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

function trigger(): HTMLButtonElement {
  return container.querySelector("button")!
}

function tooltip(): HTMLElement {
  return document.getElementById(trigger().getAttribute("aria-describedby")!)!
}

function fire(el: Element, type: string, init: MouseEventInit = {}) {
  act(() => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }))
  })
}

function escape(el: Element) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  })
}

describe("DepositTermsRows registration fee hint", () => {
  it("underlines the fee label as the only trigger and hides the text until asked", () => {
    render(false)
    expect(container.querySelectorAll("button")).toHaveLength(1)
    expect(trigger().textContent).toBe("Tag price")
    expect(tooltip().getAttribute("role")).toBe("tooltip")
    expect(tooltip().hidden).toBe(true)
    expect(tooltip().textContent).toBe(REGISTRATION_FEE_HINT)
    expect(container.textContent).toContain("5 DAI")
  })

  it("shows on hover and hides when the pointer leaves", () => {
    render(false)
    fire(trigger(), "pointerover")
    expect(tooltip().hidden).toBe(false)
    fire(trigger(), "click")
    expect(tooltip().hidden).toBe(false)
    fire(trigger(), "pointerout", { relatedTarget: document.body })
    expect(tooltip().hidden).toBe(true)
  })

  it("shows on keyboard focus, hides on Escape without leaking it, hides on blur", () => {
    render(false)
    act(() => trigger().focus())
    expect(tooltip().hidden).toBe(false)
    escape(trigger())
    expect(tooltip().hidden).toBe(true)
    expect(parentKeyDown).not.toHaveBeenCalled()
    act(() => trigger().blur())
    act(() => trigger().focus())
    expect(tooltip().hidden).toBe(false)
    act(() => trigger().blur())
    expect(tooltip().hidden).toBe(true)
  })

  it("lets Escape bubble when the text is hidden", () => {
    render(false)
    escape(trigger())
    expect(parentKeyDown).toHaveBeenCalledTimes(1)
  })

  it("toggles on tap without opening on the tap's focus", () => {
    render(false)
    fire(trigger(), "pointerdown")
    act(() => trigger().focus())
    expect(tooltip().hidden).toBe(true)
    fire(trigger(), "pointerup")
    fire(trigger(), "click")
    expect(tooltip().hidden).toBe(false)
    fire(trigger(), "click")
    expect(tooltip().hidden).toBe(true)
  })

  it("keeps the hint beside a waived fee", () => {
    render(true)
    expect(container.textContent).toContain("Waived")
    fire(trigger(), "click")
    expect(tooltip().hidden).toBe(false)
  })
})
