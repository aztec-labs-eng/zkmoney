import { act, createElement } from "react"
import type { Root } from "react-dom/client"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, it } from "vitest"
import { DropdownMenu } from "../src/components/DropdownMenu"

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

const items = [
  { icon: "settings", label: "Settings", onSelect: () => {} },
  { icon: "logout", label: "Log out", onSelect: () => {} },
]

const render = (onClose: () => void) =>
  act(() =>
    root.render(
      createElement(DropdownMenu, {
        open: true,
        onClose,
        items,
        id: "menu",
        ariaLabel: "Account",
        children: createElement("button", { type: "button" }, "Account"),
      }),
    ),
  )

it("keeps the focused item when the host re-renders with a new onClose", () => {
  render(() => {})
  const entries = [...host.querySelectorAll<HTMLElement>("[role=menuitem]")]
  expect(document.activeElement).toBe(entries[0])
  act(() => entries[1].focus())
  render(() => {})
  expect(document.activeElement).toBe(entries[1])
})
