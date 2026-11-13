import { act, createElement, useState } from "react"
import type { Root } from "react-dom/client"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { FilterChips } from "../src/components/FilterChips"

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

const options = [
  { value: "sent", label: "Sent" },
  { value: "received", label: "Received" },
  { value: "earnings", label: "Earnings" },
]

function Multi() {
  const [values, setValues] = useState<readonly string[]>([])
  return createElement(FilterChips<string>, {
    options,
    values,
    onToggle: (value: string) =>
      setValues(values.includes(value) ? values.filter((v) => v !== value) : [...values, value]),
  })
}

function Deselect() {
  const [value, setValue] = useState<string | undefined>(undefined)
  return createElement(FilterChips<string>, {
    options,
    value,
    onChange: setValue,
    allowDeselect: true,
  })
}

function Single() {
  const [value, setValue] = useState("sent")
  return createElement(FilterChips<string>, { options, value, onChange: setValue })
}

const chips = () => [...host.querySelectorAll<HTMLButtonElement>("button")]
const pressed = () => chips().map((chip) => chip.getAttribute("aria-pressed") === "true")
const press = (index: number) => act(() => chips()[index].click())

describe("FilterChips", () => {
  it("presses any number of chips on and off independently in multi-select", () => {
    act(() => root.render(createElement(Multi)))
    press(0)
    press(2)
    expect(pressed()).toEqual([true, false, true])
    press(0)
    expect(pressed()).toEqual([false, false, true])
  })

  it.each([
    { mode: "single-select", component: Single, afterRepress: [false, true, false] },
    {
      mode: "deselectable single-select",
      component: Deselect,
      afterRepress: [false, false, false],
    },
  ])(
    "$mode moves the selection and handles a press on the selected chip",
    ({ component, afterRepress }) => {
      act(() => root.render(createElement(component)))
      press(0)
      press(1)
      expect(pressed()).toEqual([false, true, false])
      press(1)
      expect(pressed()).toEqual(afterRepress)
    },
  )
})
