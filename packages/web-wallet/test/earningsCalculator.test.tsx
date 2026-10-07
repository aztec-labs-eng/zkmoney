import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick: () => void
    isDisabled?: boolean
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
}))
import { EarningsCalculator, calculatorStart } from "../src/features/savings/EarningsCalculator"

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

const total = () => host.querySelector('[data-testid="calculator-total"]')!.textContent
const field = (label: string) =>
  host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
const chip = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find(
    (b) => b.textContent === label,
  )!

describe("EarningsCalculator", () => {
  it("projects the start amount and top-ups at the rate, over the chosen horizon", () => {
    const onMove = vi.fn()
    act(() => root.render(<EarningsCalculator apy={0.055} onMove={onMove} />))
    expect(host.textContent).toContain("In 5 years you'd have")
    expect(field("Rate").value).toBe("5.5%")
    expect(total()).toMatch(/^\$4,0\d\d$/)
    act(() => chip("1 year").click())
    expect(total()).toMatch(/^\$1,1[34]\d$/)
    type(field("Monthly top-up"), "$0")
    expect(total()).toMatch(/^\$52[0-9]$/)
    act(() =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === "Move $500 to Savings")!
        .click(),
    )
    expect(onMove).toHaveBeenCalledWith(500)
  })

  it("shows contributions alone without a rate, with the year-by-year table", () => {
    act(() => root.render(<EarningsCalculator apy={undefined} onMove={() => {}} />))
    expect(total()).toBe("$3,500")
    expect(host.querySelectorAll("tbody tr")).toHaveLength(5)
    expect(host.textContent).toContain("You earn $0")
    act(() => chip("20 years").click())
    expect(host.querySelectorAll("tbody tr")).toHaveLength(20)
  })

  it("starts from the Savings balance to the cent, else Main's DAI, else the default", () => {
    const ONE = 10n ** 18n
    expect(calculatorStart({ savings: 714287899390558444472n, main: 50n * ONE })).toBe(714.28)
    // Dust or no Savings: Main's DAI, the same way.
    expect(calculatorStart({ savings: ONE / 2n, main: 1284_5n * 10n ** 17n })).toBe(1284.5)
    expect(calculatorStart({ savings: 0n, main: 50n * ONE + 999n })).toBe(50)
    // Dust everywhere, or nothing known yet: today's default.
    expect(calculatorStart({ savings: ONE / 2n, main: ONE - 1n })).toBe(500)
    expect(calculatorStart({})).toBe(500)
    expect(calculatorStart()).toBe(500)
    act(() =>
      root.render(
        <EarningsCalculator
          apy={0.055}
          balances={{ savings: 714287899390558444472n }}
          onMove={() => {}}
        />,
      ),
    )
    expect(field("Starting amount").value).toBe("$714.28")
    type(field("Starting amount"), "$900")
    expect(field("Starting amount").value).toBe("$900")
  })
})
