import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({ Icon: () => <span aria-hidden="true" /> }))

const { SelectMenu } = await import("../src/ui/SelectMenu")

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it("opens a labeled listbox and chooses an option with keyboard navigation", async () => {
  const onChange = vi.fn()
  await act(async () =>
    root.render(
      <SelectMenu
        label="Current version"
        value="0.0.1"
        options={[
          { value: "0.0.1", label: "0.0.1" },
          { value: "0.0.2", label: "0.0.2" },
        ]}
        onChange={onChange}
      />,
    ),
  )
  const trigger = container.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!
  await act(async () => trigger.click())
  expect(trigger.getAttribute("aria-expanded")).toBe("true")
  expect(container.querySelector('[role="listbox"]')?.getAttribute("aria-labelledby")).toBeTruthy()
  expect(document.activeElement?.textContent).toBe("0.0.1")

  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    ),
  )
  expect(document.activeElement?.textContent).toBe("0.0.2")
  await act(async () => (document.activeElement as HTMLButtonElement).click())
  expect(onChange).toHaveBeenCalledWith("0.0.2")
  expect(trigger.getAttribute("aria-expanded")).toBe("false")
  expect(document.activeElement).toBe(trigger)
})

it("closes on Escape without dismissing the surrounding modal", async () => {
  await act(async () =>
    root.render(
      <SelectMenu
        label="Profile"
        value="sandbox"
        options={[{ value: "sandbox", label: "sandbox" }]}
      />,
    ),
  )
  const trigger = container.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!
  await act(async () => trigger.click())
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
  await act(async () => document.activeElement?.dispatchEvent(event))
  expect(event.defaultPrevented).toBe(true)
  expect(trigger.getAttribute("aria-expanded")).toBe("false")
  expect(document.activeElement).toBe(trigger)
})
