import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ walletBalance: "1250.02" }))
vi.mock("@obsidion/front-core", () => ({
  useBalance: () => ({ walletBalance: state.walletBalance, balanceKnown: true }),
  formatDateLabel: () => "Today",
  formatTimeLabel: () => "11:58",
  normalizeAmountInput: (text: string) => text.replace(/[^\d.]/g, ""),
  isDecimalAmount: (text: string) => /^\d+(\.\d+)?$/.test(text),
  decimalPlaces: (text: string) => (text.split(".")[1] ?? "").length,
  isSafeAmountNumber: () => true,
  AMOUNT_MAX_DECIMALS: 2,
}))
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
    <button onClick={onClick} disabled={isDisabled}>
      {title}
    </button>
  ),
  GradientToggle: ({ isOn, onChange }: { isOn: boolean; onChange: (on: boolean) => void }) => (
    <button role="switch" aria-checked={isOn} onClick={() => onChange(!isOn)}>
      Include cents
    </button>
  ),
}))
vi.mock("../src/ui/Modal", () => ({
  Modal: ({ children, label }: { children: ReactNode; label?: string }) => (
    <div role="dialog" aria-label={label}>
      {children}
    </div>
  ),
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ address: "0xabc", handle: "alice" }),
}))

import { EarnScreen } from "../src/features/earn/EarnScreen"

describe("EarnScreen", () => {
  let host: HTMLDivElement
  let root: Root
  const render = async () => {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <EarnScreen />
        </MemoryRouter>,
      ),
    )
  }
  const buttons = () => [...host.querySelectorAll("button")]
  const click = (label: string) => {
    const button = buttons().find((b) => b.textContent?.trim() === label)
    if (!button) throw new Error(`no button "${label}"`)
    return act(async () => button.click())
  }
  const text = () => host.textContent ?? ""

  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-09-29T11:58:00Z"))
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
  })

  it("starts empty with the preview card and a disabled withdraw", async () => {
    await render()
    expect(host.querySelector('[data-testid="earn-balance"]')?.textContent).toBe("$0.00")
    expect(text()).toContain("What $1,000 earns at 5.5% APY")
    expect(text()).toContain("No transactions yet")
    expect(text()).toContain("Home balance · $1,250.02")
    expect(buttons().find((b) => b.textContent === "Withdraw")?.disabled).toBe(true)
  })

  it("moves funds to Earn through the sheet, then shows the history and ticks", async () => {
    await render()
    await click("Add funds")
    expect(host.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
      "Add funds to Earn",
    )
    expect(text()).toContain("Home · $1,250.02")
    await click("Move $1,000 to Earn")
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(host.querySelector('[data-testid="earn-balance"]')?.textContent).toMatch(
      /^\$1,000\.00\d{4}$/,
    )
    expect(text()).toContain("Balance transfer")
    expect(text()).toContain("Home → Earn")
    expect(text()).toContain("+$1,000.00")
    expect(text()).toContain("Home balance · $250.02")
    expect(text()).not.toContain("No transactions yet")
    expect(JSON.parse(localStorage.getItem("webwallet.earn")!)["0xabc"].balance).toBe(1000)

    // A month later the clock's next tick reads the grown balance.
    await act(async () => {
      vi.setSystemTime(new Date("2026-10-29T11:58:00Z"))
      vi.advanceTimersByTime(300)
    })
    const rewards = host.querySelector(".ww-earn-hero__rewards b")
    expect(rewards?.hasAttribute("data-positive")).toBe(true)
    expect(rewards?.textContent).not.toBe("$0.00")
  })

  it("refuses a move Home cannot cover", async () => {
    await render()
    await click("Add funds")
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Amount"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(input, "5000")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(text()).toContain("Home balance not enough")
    expect(buttons().find((b) => b.textContent === "Move $5,000 to Earn")?.disabled).toBe(true)
  })

  it("withdraws the full balance with the yield line, and sweeps cents with the toggle", async () => {
    await render()
    await click("Add funds")
    await click("Move $1,000 to Earn")
    await click("Withdraw")
    expect(host.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
      "Withdraw to Home",
    )
    expect(text()).toContain("Yield earned while in Earn")
    await click("Withdraw $1,000 to Home")
    expect(host.querySelector('[data-testid="earn-balance"]')?.textContent).toBe("$0.00")
    expect(text()).toContain("Earn → Home")
    expect(text()).toContain("-$1,000.00")

    await click("Include cents")
    expect(host.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true")
    expect(host.querySelector('[data-testid="earn-balance"]')?.textContent).toMatch(/^\$0\.02/)
    expect(text()).toContain("Home balance · $1,250.00")
  })
})
