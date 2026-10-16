import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { ActivityListRow } from "../src/components/ActivityListRow"
import { ActivityRowVariantContext } from "../src/components/ActivityRowVariantContext"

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
  expect(container.querySelectorAll(".zkm-activity-row__end > button")).toHaveLength(1)

  await act(async () => more?.click())
  const sweep = document.querySelector<HTMLButtonElement>('[role="menuitem"]')
  expect(sweep?.textContent).toBe("Sweep manually")
  expect(sweep?.querySelector("svg")).not.toBeNull()

  await act(async () => sweep?.click())
  expect(onSweep).toHaveBeenCalledOnce()
  expect(onOpen).not.toHaveBeenCalled()
  expect(document.querySelector('[role="menu"]')).toBeNull()

  await act(async () => details?.click())
  expect(onOpen).toHaveBeenCalledOnce()

  await act(async () => root.unmount())
  container.remove()
})

it("marks a completed split row without another button", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(
      createElement(ActivityListRow, {
        variant: "split",
        counterparty: "Received from Ada",
        timestamp: "Today, 15:07",
        amount: "+$120.00",
        completed: true,
        onClick: vi.fn(),
      }),
    )
  })
  expect(container.querySelector('[aria-label="Done"] svg')).not.toBeNull()
  expect(container.querySelector(".zkm-activity-row__end button")).toBeNull()
  await act(async () => root.unmount())
  container.remove()
})

it("takes avatar sizing from the surrounding variant, with explicit props taking precedence", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  const root = createRoot(container)
  const row = { counterparty: "Ada", timestamp: "Today", amount: "$12.00" }
  await act(async () => {
    root.render(createElement(ActivityRowVariantContext.Provider, { value: "compact" },
      createElement(ActivityListRow, { ...row, avatar: { name: "Ada", colors: ["#111", "#222"] } }),
      createElement(ActivityListRow, { ...row, avatarIcon: "wallet" }),
      createElement(ActivityListRow, { ...row, variant: "split" }),
    ))
  })
  expect(container.querySelectorAll(".zkm-activity-row--compact")).toHaveLength(2)
  expect(container.querySelectorAll(".zkm-activity-row--split")).toHaveLength(1)
  expect([...container.querySelectorAll<HTMLElement>(".zkm-avatar__disc")].map((avatar) => avatar.style.width))
    .toEqual(["36px", "36px", "40px"])
  await act(async () => root.unmount())
})

it("hides compact actions only when the row has a detail target", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  const root = createRoot(container)
  const row = {
    variant: "compact" as const,
    counterparty: "Ada",
    timestamp: "Today",
    amount: "$12.00",
    actions: [{ title: "Send", onClick: vi.fn() }],
  }
  await act(async () => root.render(createElement(ActivityListRow, { ...row, onClick: vi.fn() })))
  expect(container.querySelector(".zkm-activity-row__actions")).toBeNull()
  await act(async () => root.render(createElement(ActivityListRow, row)))
  expect(container.querySelector(".zkm-activity-row__actions")?.textContent).toBe("Send")
  await act(async () => root.unmount())
})

it("measures the menu, follows its trigger, and closes when the trigger leaves view", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  let trigger = { left: 100, right: 132, top: 700, bottom: 732, width: 32, height: 32 }
  const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return (this.classList.contains("zkm-activity-row__menu")
      ? { left: 0, right: 250, top: 0, bottom: 120, width: 250, height: 120 }
      : trigger) as DOMRect
  })
  try {
    await act(async () => root.render(createElement(ActivityListRow, {
      variant: "split", counterparty: "Deposit", timestamp: "Today", amount: "$12.00",
      actions: [{ title: "Recover", onClick: vi.fn() }],
    })))
    await act(async () => container.querySelector<HTMLButtonElement>("button")!.click())
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expect(menu.style.left).toBe("8px")
    expect(menu.style.top).toBe("574px")
    trigger = { ...trigger, top: 600, bottom: 632 }
    await act(async () => {
      window.dispatchEvent(new Event("scroll"))
      await new Promise(requestAnimationFrame)
    })
    expect(menu.style.top).toBe("638px")
    trigger = { ...trigger, top: -132, bottom: -100 }
    await act(async () => {
      window.dispatchEvent(new Event("scroll"))
      await new Promise(requestAnimationFrame)
    })
    expect(document.querySelector('[role="menu"]')).toBeNull()
  } finally {
    bounds.mockRestore()
    await act(async () => root.unmount())
    container.remove()
  }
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
