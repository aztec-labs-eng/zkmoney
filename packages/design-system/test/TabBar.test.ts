import { act, createElement, useState } from "react"
import type { Root } from "react-dom/client"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { TabBar } from "../src/components/TabBar"

let host: HTMLDivElement
let root: Root
let changes: [string, { replace: boolean }][]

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
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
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
  bar.getBoundingClientRect = () => ({ top: 0, height: 60 } as DOMRect)
  document.elementFromPoint = (x, y) => {
    if (cover) return cover
    if (y !== BAR_MIDDLE || x < 0 || x >= 170) return document.body
    return tabEls.find((_, i) => x >= i * 60 && x < i * 60 + 50) ?? bar
  }
}

const tab = (label: string) =>
  [...host.querySelectorAll(".zkm-tab-bar__tab")].find((el) => el.textContent === label)!
const current = () => host.querySelector("[aria-current]")?.textContent

// jsdom has no PointerEvent; React reads the type, position, button and isPrimary.
function fire(target: Element, type: string, init: MouseEventInit & { isPrimary?: boolean } = {}) {
  const { isPrimary = true, ...mouse } = init
  act(() => {
    target.dispatchEvent(
      Object.assign(new MouseEvent(type, { bubbles: true, clientY: BAR_MIDDLE, ...mouse }), {
        isPrimary,
      }),
    )
  })
}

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
