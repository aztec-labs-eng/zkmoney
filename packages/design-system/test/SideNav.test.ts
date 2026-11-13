import { act, createElement } from "react"
import type { Root } from "react-dom/client"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { SideNavExpandable, SideNavItem } from "../src/components/SideNav"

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

let selects = 0

function render(props: { selected?: boolean; childSelected?: boolean }) {
  act(() =>
    root.render(
      createElement(SideNavExpandable, {
        icon: "wallet-line",
        label: "Wallet",
        toggleLabel: "Toggle",
        onSelect: () => selects++,
        ...props,
        children: createElement(SideNavItem, { icon: "add-large-line", label: "Payments" }),
      }),
    ),
  )
}

const toggle = () => host.querySelector<HTMLButtonElement>('[aria-label="Toggle"]')!
const items = () => host.querySelector<HTMLElement>(".zkm-side-nav-expandable__items")!
const headerSelected = () =>
  host
    .querySelector(".zkm-side-nav-expandable__header")!
    .classList.contains("zkm-side-nav-expandable__header--selected")
const click = (button: HTMLButtonElement) => act(() => button.click())

describe("SideNavExpandable", () => {
  it.each([
    { current: "the header's page", props: { selected: true } },
    { current: "a sub-entry's page", props: { childSelected: true } },
  ])("the chevron collapses and reopens it while $current is current", ({ props }) => {
    render(props)
    expect(toggle().getAttribute("aria-expanded")).toBe("true")

    click(toggle())
    expect(toggle().getAttribute("aria-expanded")).toBe("false")
    expect(items().hidden).toBe(true)
    expect(headerSelected()).toBe(true)

    click(toggle())
    expect(toggle().getAttribute("aria-expanded")).toBe("true")
    expect(items().hidden).toBe(false)
    expect(headerSelected()).toBe(!!props.selected)
  })

  it("stays as the chevron left it until a page in it becomes current again", () => {
    render({ childSelected: true })
    click(toggle())
    render({ childSelected: true })
    expect(toggle().getAttribute("aria-expanded")).toBe("false")

    render({})
    expect(toggle().getAttribute("aria-expanded")).toBe("false")
    render({ selected: true })
    expect(toggle().getAttribute("aria-expanded")).toBe("true")
  })

  it("keeps a held open state across a remount", () => {
    let held = true
    const mount = () =>
      act(() =>
        root.render(
          createElement(SideNavExpandable, {
            icon: "wallet-line",
            label: "Wallet",
            toggleLabel: "Toggle",
            onSelect: () => {},
            expanded: held,
            onExpandedChange: (next: boolean) => {
              held = next
              mount()
            },
            children: createElement(SideNavItem, { icon: "add-large-line", label: "Payments" }),
          }),
        ),
      )
    mount()
    click(toggle())
    act(() => root.unmount())
    root = createRoot(host)
    mount()
    expect(toggle().getAttribute("aria-expanded")).toBe("false")
  })

  it("selects the page from the label without toggling", () => {
    render({ childSelected: true })
    const before = selects
    click(host.querySelector<HTMLButtonElement>(".zkm-side-nav-expandable__select")!)
    expect(selects).toBe(before + 1)
    expect(toggle().getAttribute("aria-expanded")).toBe("true")
  })
})
