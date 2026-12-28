import { act, createElement, useState } from "react"
import type { Root } from "react-dom/client"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TabBar } from "../src/components/TabBar"

let host: HTMLDivElement
let root: Root
let changes: [string, { replace: boolean }][]
/** Tabs the host refuses, as the wallet does when a sheet opens instead. */
let refused: Set<string>
/** Android vibrations. */
let buzzes: number

class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  globalThis.ResizeObserver ??= NoResize
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  changes = []
  refused = new Set()
  buzzes = 0
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Reflect.deleteProperty(navigator, "userAgent")
  Reflect.deleteProperty(navigator, "vibrate")
  vi.unstubAllGlobals()
})

const tabs = [
  { name: "home", label: "Home", icon: "home" },
  { name: "send", label: "Send", icon: "send" },
  { name: "withdraw", label: "Withdraw", icon: "tray-withdraw" },
]

function Host() {
  const [active, setActive] = useState("home")
  return createElement(TabBar, {
    tabs,
    activeTab: active,
    onTabChange: (name, change) => {
      changes.push([name, change])
      if (refused.has(name)) return false
      setActive(name)
    },
  })
}

const BAR_MIDDLE = 30
let cover: Element | null = null

/** Lays the bar out 60px tall with its tabs 50px wide and 10px apart from x = 0; `cover` sits over it. */
function render() {
  act(() => root.render(createElement(Host)))
  const bar = host.firstElementChild!
  const tabEls = [...host.querySelectorAll(".zkm-tab-bar__tab")]
  bar.getBoundingClientRect = () => ({ top: 0, left: 0, height: 60, width: 170 } as DOMRect)
  document.elementFromPoint = (x, y) => {
    if (cover) return cover
    if (y !== BAR_MIDDLE || x < 0 || x >= 170) return document.body
    return tabEls.find((_, i) => x >= i * 60 && x < i * 60 + 50) ?? bar
  }
}

const tab = (label: string) =>
  [...host.querySelectorAll(".zkm-tab-bar__tab")].find((el) => el.textContent === label)!
const current = () => host.querySelector("[aria-current]")?.textContent

// jsdom has no PointerEvent; React reads the type, position, button, isPrimary and pointerType.
function fire(
  target: Element,
  type: string,
  init: MouseEventInit & { isPrimary?: boolean; pointerType?: string } = {},
) {
  const { isPrimary = true, pointerType = "mouse", ...mouse } = init
  act(() => {
    target.dispatchEvent(
      Object.assign(new MouseEvent(type, { bubbles: true, clientY: BAR_MIDDLE, ...mouse }), {
        isPrimary,
        pointerType,
      }),
    )
  })
}

describe("TabBar lens", () => {
  it("is hidden from assistive technology, and absent when no tab is active", () => {
    render()
    expect(host.querySelector(".zkm-tab-bar__indicator")?.getAttribute("aria-hidden")).toBe("true")
    act(() => root.render(createElement(TabBar, { tabs, activeTab: "activity" })))
    expect([host.querySelector(".zkm-tab-bar__indicator"), current()]).toEqual([null, undefined])
  })
})

describe("TabBar docked", () => {
  it("draws no lens, keeps each tab a named button, and switches on a tap or a keyboard press", () => {
    act(() =>
      root.render(
        createElement(TabBar, {
          tabs,
          activeTab: "home",
          docked: true,
          onTabChange: (name, change) => void changes.push([name, change]),
        }),
      ),
    )
    expect(host.firstElementChild!.classList.contains("zkm-tab-bar--docked")).toBe(true)
    expect(host.querySelector(".zkm-tab-bar__indicator")).toBeNull()
    expect([...host.querySelectorAll("button")].map((el) => el.textContent)).toEqual([
      "Home",
      "Send",
      "Withdraw",
    ])
    fire(tab("Send"), "click", { detail: 1 })
    fire(tab("Withdraw"), "click", { detail: 0 })
    expect(changes).toEqual([
      ["send", { replace: false }],
      ["withdraw", { replace: false }],
    ])
  })
})

describe("TabBar drag", () => {
  it("switches to each tab a pressed pointer crosses, pushing once per drag, and the release keeps the last", () => {
    render()
    fire(tab("Home"), "pointerdown", { clientX: 10 })
    fire(tab("Home"), "pointermove", { clientX: 55 })
    expect(current()).toBe("Home")
    fire(tab("Home"), "pointermove", { clientX: 70, clientY: 0 })
    expect(current()).toBe("Send")
    fire(tab("Home"), "pointermove", { clientX: 130, clientY: 85 })
    expect(current()).toBe("Withdraw")
    fire(tab("Home"), "pointerup", { clientX: 130 })
    fire(tab("Home"), "click", { detail: 1 })
    expect(current()).toBe("Withdraw")
    expect(changes).toEqual([
      ["send", { replace: false }],
      ["withdraw", { replace: true }],
    ])
  })

  it("still switches on a tap or a keyboard press after a drag", () => {
    render()
    fire(tab("Home"), "pointerdown", { clientX: 10 })
    fire(tab("Home"), "pointermove", { clientX: 70 })
    fire(tab("Home"), "pointerup", { clientX: 70 })
    fire(tab("Withdraw"), "click", { detail: 0 })
    expect(current()).toBe("Withdraw")
    fire(tab("Home"), "pointerdown", { clientX: 10 })
    fire(tab("Home"), "pointerup", { clientX: 10 })
    fire(tab("Home"), "click", { detail: 1 })
    expect(current()).toBe("Home")
  })

  it.each([
    [
      "the pointer moves well above the bar",
      () => fire(tab("Home"), "pointermove", { clientX: 70, clientY: -40 }),
    ],
    // React derives pointerleave from pointerout.
    [
      "the pointer leaves the bar",
      () => fire(tab("Home"), "pointerout", { clientX: 10, relatedTarget: document.body }),
    ],
    [
      "something covers the bar",
      () => {
        cover = document.body
        fire(tab("Home"), "pointermove", { clientX: 70 })
        cover = null
      },
    ],
  ])("ends the drag once %s", (_, leave) => {
    render()
    fire(tab("Home"), "pointerdown", { clientX: 10 })
    leave()
    fire(tab("Home"), "pointermove", { clientX: 130 })
    expect(current()).toBe("Home")
  })

  it("follows only the first finger and only the main mouse button", () => {
    render()
    fire(tab("Home"), "pointerdown", { clientX: 10, button: 2 })
    fire(tab("Home"), "pointermove", { clientX: 130 })
    expect(current()).toBe("Home")
    fire(tab("Home"), "pointerdown", { clientX: 10 })
    fire(tab("Withdraw"), "pointerdown", { clientX: 130, isPrimary: false })
    fire(tab("Withdraw"), "pointermove", { clientX: 70, isPrimary: false })
    fire(tab("Withdraw"), "pointerup", { clientX: 70, isPrimary: false })
    expect(current()).toBe("Home")
    fire(tab("Home"), "pointermove", { clientX: 130 })
    expect(current()).toBe("Withdraw")
  })
})

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1"

/** iOS Safari, or Android Chrome, which has the Vibration API. */
function platform(kind: "ios" | "android") {
  if (kind === "ios")
    Object.defineProperty(navigator, "userAgent", { value: IPHONE, configurable: true })
  else Object.defineProperty(navigator, "vibrate", { value: () => buzzes++, configurable: true })
}

const tap = (label: string) => fire(tab(label), "click", { detail: 1 })
const switchOf = (label: string) => tab(label).querySelector("input")!
/** Ends the touch on a switch at x, as iOS does; true when the bar silenced the switch. */
function lift(input: Element, x: number) {
  const end = Object.assign(new Event("touchend", { bubbles: true, cancelable: true }), {
    changedTouches: [{ clientX: x, clientY: BAR_MIDDLE }],
  })
  act(() => {
    input.dispatchEvent(end)
  })
  return end.defaultPrevented || (input as HTMLInputElement).disabled
}
/** A finger tap on a tab's switch; true when the bar silenced the switch. */
function touchTap(label: string, x: number) {
  const input = switchOf(label)
  fire(input, "pointerdown", { clientX: x, pointerType: "touch" })
  fire(input, "pointerup", { clientX: x, pointerType: "touch" })
  const silenced = lift(input, x)
  // When it is not silenced, WebKit clicks the switch as the touch ends.
  if (!silenced) fire(input, "click", { detail: 0 })
  return silenced
}

describe("TabBar haptics", () => {
  it("covers each tab with a native switch on iOS, hidden from assistive technology", () => {
    platform("ios")
    render()
    for (const label of ["Home", "Send", "Withdraw"]) {
      const input = tab(label).querySelector<HTMLInputElement>(
        ":scope > .zkm-tab-bar__haptic[aria-hidden] > input",
      )!
      expect([input.getAttribute("type"), input.hasAttribute("switch"), input.tabIndex]).toEqual([
        "checkbox",
        true,
        -1,
      ])
    }
    expect(current()).toBe("Home")
  })

  it("on iOS lets a tap toggle its switch only when the tap changes the tab", () => {
    platform("ios")
    refused.add("withdraw")
    render()
    expect(touchTap("Send", 70)).toBe(false)
    expect(current()).toBe("Send")
    const before = switchOf("Send")
    expect(touchTap("Send", 70)).toBe(true)
    // WebKit stops tracking a disabled switch and drops a removed one's hold.
    expect([before.disabled, before.isConnected]).toEqual([true, false])
    expect(touchTap("Withdraw", 130)).toBe(true)
    expect(current()).toBe("Send")
    expect(changes.map(([name]) => name)).toEqual(["send", "send", "withdraw"])
  })

  it("on iOS jumps the pressed switch to the finger's other half for each change a drag makes", () => {
    platform("ios")
    refused.add("withdraw")
    render()
    const input = switchOf("Home")
    const half = (x: number) =>
      (x - parseFloat(input.style.left)) / parseFloat(input.style.width) < 0.5 ? "left" : "right"
    const move = (x: number) => fire(input, "pointermove", { clientX: x, pointerType: "touch" })
    fire(input, "pointerdown", { clientX: 10, pointerType: "touch" })
    expect(half(10)).toBe("left")
    move(70)
    expect([current(), half(70)]).toEqual(["Send", "right"])
    move(130)
    move(70)
    expect([current(), half(70)]).toEqual(["Send", "right"])
    move(10)
    expect([current(), half(10)]).toEqual(["Home", "left"])
    expect(lift(input, 10)).toBe(true)
    expect([input.style.cssText, input.disabled]).toEqual(["", true])
  })

  it("on iOS silences a switch whose touch is cancelled", () => {
    platform("ios")
    render()
    const input = switchOf("Send")
    fire(input, "pointerdown", { clientX: 70, pointerType: "touch" })
    act(() => {
      input.dispatchEvent(new Event("touchcancel", { bubbles: true }))
    })
    expect([current(), input.disabled, input.isConnected]).toEqual(["Home", true, false])
  })

  it("on iOS lets a mouse click on a switch reach its tab", () => {
    platform("ios")
    render()
    const input = switchOf("Send")
    fire(input, "pointerdown", { clientX: 70 })
    fire(input, "pointerup", { clientX: 70 })
    fire(input, "click", { detail: 1 })
    expect(current()).toBe("Send")
  })

  it("vibrates on Android for each tap or drag that changes the tab", () => {
    platform("android")
    refused.add("withdraw")
    render()
    expect(host.querySelector(".zkm-tab-bar__haptic")).toBeNull()
    tap("Send")
    tap("Send")
    fire(tab("Home"), "click", { detail: 0 })
    expect([current(), buzzes]).toEqual(["Home", 1])
    fire(tab("Home"), "pointerdown", { clientX: 10 })
    fire(tab("Home"), "pointermove", { clientX: 70 })
    fire(tab("Home"), "pointermove", { clientX: 130 })
    fire(tab("Home"), "pointermove", { clientX: 70 })
    expect([current(), buzzes]).toEqual(["Send", 2])
  })

  it("stays silent when motion is reduced", () => {
    platform("ios")
    platform("android")
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }))
    render()
    expect(touchTap("Send", 70)).toBe(true)
    tap("Withdraw")
    expect([current(), buzzes]).toEqual(["Withdraw", 0])
  })
})

describe("tab badge", () => {
  it("shows a tab's badge inside that tab, read after its label", () => {
    act(() =>
      root.render(
        createElement(TabBar, {
          tabs: [tabs[0], { ...tabs[1], badge: createElement("span", null, "New") }],
          activeTab: "home",
        }),
      ),
    )
    const [home, send] = [...host.querySelectorAll("button")]
    expect(home.textContent).toBe("Home")
    expect(send.textContent).toBe("SendNew")
  })
})
