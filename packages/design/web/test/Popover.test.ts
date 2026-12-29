import { act, createElement, useState } from "react"
import type { Root } from "react-dom/client"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Popover } from "../src/components/Popover"

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function Harness() {
  const [open, setOpen] = useState(false)
  return createElement(
    "div",
    null,
    createElement(Popover, {
      open,
      onClose: () => setOpen(false),
      id: "panel",
      ariaLabel: "Filters",
      content: createElement(
        "div",
        null,
        createElement("p", { id: "inside-text" }, "Pick filters"),
        createElement("button", { id: "first" }, "Reset"),
        createElement("button", { id: "last" }, "Show results"),
      ),
      children: createElement(
        "button",
        { id: "trigger", onClick: () => setOpen(!open) },
        "Filters",
      ),
    }),
    createElement("button", { id: "outside" }, "Elsewhere"),
  )
}

const byId = (id: string) => host.querySelector<HTMLElement>(`#${id}`)!
const dialog = () => host.querySelector('[role="dialog"]')
const open = () => {
  act(() => root.render(createElement(Harness)))
  act(() => byId("trigger").click())
}
const pointerDown = (target: Element) =>
  act(() => target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })))

describe("Popover", () => {
  it("opens as a dialog with focus on its first control", () => {
    open()
    expect(dialog()).not.toBeNull()
    expect(document.activeElement).toBe(byId("first"))
  })

  it("closes on Escape and returns focus to the trigger", () => {
    open()
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      )
    })
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(byId("trigger"))
  })

  it("stays open on a press inside and closes on a press outside", () => {
    open()
    pointerDown(byId("inside-text"))
    expect(dialog()).not.toBeNull()
    pointerDown(byId("outside"))
    expect(dialog()).toBeNull()
  })

  it("closes when focus leaves it for the page", () => {
    open()
    act(() => byId("last").focus())
    expect(dialog()).not.toBeNull()
    act(() => byId("outside").focus())
    expect(dialog()).toBeNull()
  })
})
