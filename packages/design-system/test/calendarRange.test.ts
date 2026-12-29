import { act, createElement, useState } from "react"
import type { Root } from "react-dom/client"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { monthGrid, nextRange } from "../src/calendarRange"
import type { DateRange } from "../src/calendarRange"
import { MonthCalendar } from "../src/components/MonthCalendar"

describe("nextRange", () => {
  it.each([
    ["starts a range with no start", {}, "2026-11-05", { from: "2026-11-05" }],
    [
      "ends an open range on a later day",
      { from: "2026-11-01" },
      "2026-11-13",
      { from: "2026-11-01", to: "2026-11-13" },
    ],
    [
      "ends an open range on its start day",
      { from: "2026-11-01" },
      "2026-11-01",
      { from: "2026-11-01", to: "2026-11-01" },
    ],
    [
      "restarts on a day before the start",
      { from: "2026-11-10" },
      "2026-11-02",
      { from: "2026-11-02" },
    ],
    [
      "restarts after a complete range",
      { from: "2026-11-01", to: "2026-11-13" },
      "2026-11-20",
      { from: "2026-11-20" },
    ],
  ] as [string, DateRange, string, DateRange][])("%s", (_, range, day, expected) => {
    expect(nextRange(range, day)).toEqual(expected)
  })
})

describe("monthGrid", () => {
  it.each([
    ["Monday", 1, 6],
    ["Sunday", 7, 0],
  ])("places 1 November 2026 under its weekday when weeks start on %s", (_, firstDay, column) => {
    const weeks = monthGrid("2026-11", firstDay)
    expect(weeks[0][column]).toBe("2026-11-01")
    expect(weeks.flat().filter(Boolean)).toHaveLength(30)
  })
})

describe("MonthCalendar", () => {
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
    const [month, setMonth] = useState("2026-11")
    const [range, setRange] = useState<DateRange>({})
    return createElement(MonthCalendar, {
      month,
      onMonthChange: setMonth,
      range,
      onSelect: (day) => setRange((current) => nextRange(current, day)),
      max: "2026-11-13",
      locale: "en-GB",
      previousMonthLabel: "Previous",
      nextMonthLabel: "Next",
      ariaLabel: "Range",
    })
  }

  const day = (iso: string) => host.querySelector<HTMLButtonElement>(`[data-day="${iso}"]`)!
  const selectedDays = () =>
    [...host.querySelectorAll('[role="gridcell"][aria-selected="true"] [data-day]')].map((cell) =>
      cell.getAttribute("data-day"),
    )
  const press = (key: string) =>
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
    })

  it("selects the days between two picks", () => {
    act(() => root.render(createElement(Harness)))
    act(() => day("2026-11-03").click())
    act(() => day("2026-11-06").click())
    expect(selectedDays()).toEqual(["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"])
  })

  it("disables the days after max and ignores a pick there", () => {
    act(() => root.render(createElement(Harness)))
    expect(day("2026-11-13").getAttribute("aria-disabled")).toBeNull()
    expect(day("2026-11-14").getAttribute("aria-disabled")).toBe("true")
    act(() => day("2026-11-20").click())
    expect(selectedDays()).toEqual([])
  })

  it.each([
    ["ArrowRight", "2026-11-04"],
    ["ArrowLeft", "2026-11-02"],
    ["ArrowDown", "2026-11-10"],
    ["ArrowUp", "2026-10-27"],
    ["Home", "2026-11-02"],
    ["End", "2026-11-08"],
    ["PageUp", "2026-10-03"],
    ["PageDown", "2026-11-13"],
  ])("moves focus and the one tab stop on %s", (key, expected) => {
    act(() => root.render(createElement(Harness)))
    act(() => day("2026-11-03").focus())
    press(key)
    expect(document.activeElement?.getAttribute("data-day")).toBe(expected)
    expect([...host.querySelectorAll('[data-day][tabindex="0"]')]).toEqual([document.activeElement])
  })
})
