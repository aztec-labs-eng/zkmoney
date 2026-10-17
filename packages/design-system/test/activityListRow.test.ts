import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { ActivityListRow } from "../src/components/ActivityListRow"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

it("keeps split-row actions separate from the detail target", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  const onOpen = vi.fn()
  const onSweep = vi.fn()

  await act(async () => {
    root.render(
      createElement(ActivityListRow, {
        variant: "split",
        counterparty: "Deposit",
        timestamp: "Today, 11:15",
        amount: "+$74.65",
        onClick: onOpen,
        ariaLabel: "Open deposit details",
        actions: [{ title: "Sweep manually", icon: "broom", onClick: onSweep }],
      }),
    )
  })

  const more = container.querySelector<HTMLButtonElement>(
    'button[aria-label="More actions for Deposit"]',
  )
  const details = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Open deposit details"]',
  )
  await act(async () => more?.click())
  const sweep = document.querySelector<HTMLButtonElement>('[role="menuitem"]')
  await act(async () => sweep?.click())
  expect(onSweep).toHaveBeenCalledOnce()
  expect(onOpen).not.toHaveBeenCalled()
  expect(document.querySelector('[role="menu"]')).toBeNull()

  await act(async () => details?.click())
  expect(onOpen).toHaveBeenCalledOnce()

  await act(async () => root.unmount())
  container.remove()
})

it("supports menu arrow navigation, Tab handback, Escape, and focus-out", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(ActivityListRow, {
      variant: "split", counterparty: "Deposit", timestamp: "Today", amount: "$12.00",
      actions: [
        { title: "Unavailable", disabled: true },
        { title: "Sweep", onClick: vi.fn() },
        { title: "Recover", onClick: vi.fn() },
      ],
    })))
    const trigger = container.querySelector<HTMLButtonElement>("button")!
    const key = async (target: Element, value: string) => {
      await act(async () => target.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true })))
    }
    await key(trigger, "ArrowDown")
    expect(document.activeElement?.textContent).toBe("Sweep")
    await key(document.activeElement!, "ArrowDown")
    expect(document.activeElement?.textContent).toBe("Recover")
    await key(document.activeElement!, "Tab")
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    await key(trigger, "ArrowUp")
    expect(document.activeElement?.textContent).toBe("Recover")
    await key(document.activeElement!, "Escape")
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    await act(async () => trigger.click())
    await act(async () => trigger.focus())
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    await act(async () => trigger.click())
    expect(document.querySelector('[role="menu"]')).toBeNull()
    await act(async () => trigger.click())
    container.tabIndex = -1
    await act(async () => container.focus())
    expect(document.querySelector('[role="menu"]')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

it("closes when a scroller clips the trigger while it remains inside the viewport", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  let visibilityChanged: IntersectionObserverCallback = () => {}
  const observe = vi.fn()
  const disconnect = vi.fn()
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { visibilityChanged = callback }
    observe = observe
    disconnect = disconnect
  })
  try {
    await act(async () => root.render(createElement(ActivityListRow, {
      variant: "split", counterparty: "Deposit", timestamp: "Today", amount: "$12.00",
      actions: [{ title: "Recover", onClick: vi.fn() }],
    })))
    const trigger = container.querySelector<HTMLButtonElement>("button")!
    await act(async () => trigger.click())
    expect(observe).toHaveBeenCalledWith(trigger)
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    await act(async () => visibilityChanged(
      [{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver,
    ))
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(disconnect).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
    await act(async () => root.unmount())
    container.remove()
  }
})
