import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  Icon: ({ name }: { name: string }) => <i data-icon={name} />,
}))
import { AccountSwitcher } from "../src/features/savings/AccountSwitcher"

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const render = (selected: "main" | "savings", onSelect = vi.fn()) => {
  act(() =>
    root.render(
      <AccountSwitcher
        selected={selected}
        onSelect={onSelect}
        mainBalance="$1,000.12"
        savingsBalance="$200.00"
        total="$1,200.12"
        apyLabel="5.5% APY"
      />,
    ),
  )
  return onSelect
}
const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-label="Select account"]')!
const options = () => [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')]

describe("AccountSwitcher", () => {

  it("picks an account and closes; Escape closes too", () => {
    const onSelect = render("main")
    act(() => trigger().click())
    act(() => options()[1].click())
    expect(onSelect).toHaveBeenCalledWith("savings")
    expect(options()).toHaveLength(0)
    expect(document.activeElement).toBe(trigger())
    act(() => trigger().click())
    expect(options()).toHaveLength(2)
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    })
    expect(options()).toHaveLength(0)
    expect(document.activeElement).toBe(trigger())
  })

  it("closes when clicking outside", () => {
    render("savings")
    act(() => trigger().click())
    act(() => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })))
    expect(options()).toHaveLength(0)
    expect(trigger().getAttribute("aria-expanded")).toBe("false")
  })
})
