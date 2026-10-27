import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const ONE = 10n ** 18n
const DAY = 24 * 60 * 60 * 1000
const WATCH_KEY = "@obsidion/savings/idle-watch"
const state = vi.hoisted(() => ({
  config: { savingsSuggestions: false, savingsBuffer: "100" } as Record<string, unknown>,
  setConfig: vi.fn(),
  storage: new Map<string, string>(),
  quote: vi.fn(),
  position: { shares: 0n, value: 0n, sharePrice: 10n ** 18n, apy: 0.05 as number | undefined },
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useConfigValue: (key: string) => ({
    value: state.config[key],
    setValue: async (value: unknown) => {
      state.setConfig(key, value)
      state.config[key] = value
    },
  }),
  useSavings: () => ({ available: true, position: state.position, quote: state.quote }),
}))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({
  webStorage: {
    getItem: async (key: string) => state.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void state.storage.set(key, value),
  },
}))
vi.mock("@obsidion/web-ds", () => ({
  Icon: () => null,
  GradientText: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  TopNavIconButton: ({ onClick }: { onClick: () => void }) => (
    <button aria-label="Close" onClick={onClick} />
  ),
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
vi.mock("../src/ui/Modal", () => ({
  Modal: ({ children }: { children: ReactNode }) => <div role="dialog">{children}</div>,
}))
// The move sheet's own dependencies are not under test here; only its payback wording is used.
vi.mock("../src/features/savings/MoveFundsSheet", () => ({
  paybackLabel: (years: number) => `${Math.max(1, Math.round(years * 365))} days`,
}))

import { IdleSavingsSuggestion } from "../src/features/savings/IdleSavingsSuggestion"
import { SavingsDefaultSheet } from "../src/features/savings/SavingsDefaultSheet"
import { __resetIdleWatchForTests } from "../src/features/savings/savingsDefault"

// Fees: $2 to move in, $1 to move back out; the out quote prices shares at one DAI each.
const fees = (direction: "in" | "out", amount: bigint) => {
  const fee = direction === "in" ? 2n * ONE : ONE
  return { direction, amount, value: amount, net: amount - fee, fee }
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  __resetIdleWatchForTests()
  vi.useFakeTimers({ now: 100 * DAY })
  state.config = { savingsSuggestions: false, savingsBuffer: "100" }
  state.setConfig.mockReset()
  state.storage.clear()
  state.quote.mockReset()
  state.quote.mockImplementation(async (direction: "in" | "out", amount: bigint) =>
    fees(direction, amount),
  )
  state.position = { shares: 0n, value: 0n, sharePrice: ONE, apy: 0.05 }
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
  })
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)
const savedWatch = () => JSON.parse(state.storage.get(WATCH_KEY) ?? "null")

async function renderSuggestion(main: bigint | undefined, onReview = vi.fn()) {
  act(() => root.render(<IdleSavingsSuggestion main={main} onReview={onReview} />))
  await settle()
  return onReview
}

describe("IdleSavingsSuggestion", () => {
  it("watches nothing and quotes nothing until the user opts in", async () => {
    state.storage.set(WATCH_KEY, JSON.stringify({ aboveSince: 0, lowest: String(600n * ONE) }))
    await renderSuggestion(700n * ONE)
    expect(host.textContent).toBe("")
    expect(state.quote).not.toHaveBeenCalled()
    expect(savedWatch()).toEqual({ aboveSince: 0, lowest: String(600n * ONE) })
  })

  it("starts the watch on a balance above the buffer and suggests nothing before 7 days", async () => {
    state.config.savingsSuggestions = true
    await renderSuggestion(700n * ONE)
    expect(savedWatch()).toEqual({ aboveSince: 100 * DAY, lowest: String(700n * ONE) })
    expect(host.textContent).toBe("")
    expect(state.quote).not.toHaveBeenCalled()
  })

  it("suggests what stayed over the buffer, with both fees and the net rate, and reviews it", async () => {
    state.config.savingsSuggestions = true
    state.storage.set(
      WATCH_KEY,
      JSON.stringify({ aboveSince: 92 * DAY, lowest: String(600n * ONE) }),
    )
    const onReview = await renderSuggestion(700n * ONE)
    expect(state.quote).toHaveBeenCalledWith("in", 500n * ONE)
    expect(state.quote).toHaveBeenCalledWith("out", 498n * ONE)
    expect(host.textContent).toContain("$500.00 has stayed in Main Account for 7 days or more")
    expect(host.textContent).toContain("earns back the $3.00 to move in and back out")
    // (498 × 1.05 − 1) / 500 − 1 = 4.38%.
    expect(host.textContent).toContain("that is 4.4% over 12 months. The rate is variable.")
    act(() => button("Review move")!.click())
    // The move sheet puts its fee on top, so Main pays about the idle $500.
    expect(onReview).toHaveBeenCalledWith("498")
  })

  it("hides for 7 days on Not now", async () => {
    state.config.savingsSuggestions = true
    state.storage.set(
      WATCH_KEY,
      JSON.stringify({ aboveSince: 92 * DAY, lowest: String(600n * ONE) }),
    )
    await renderSuggestion(700n * ONE)
    act(() => button("Not now")!.click())
    await settle()
    expect(host.textContent).toBe("")
    expect(savedWatch().snoozedUntil).toBe(107 * DAY + 500)
  })

  it("makes no suggestion that takes over a year to earn back its fees", async () => {
    state.config.savingsSuggestions = true
    state.storage.set(WATCH_KEY, JSON.stringify({ aboveSince: 0, lowest: String(110n * ONE) }))
    await renderSuggestion(110n * ONE)
    expect(state.quote).toHaveBeenCalledWith("in", 10n * ONE)
    expect(host.textContent).toBe("")
  })

  it("ends the watch when Main falls to the buffer", async () => {
    state.config.savingsSuggestions = true
    state.storage.set(WATCH_KEY, JSON.stringify({ aboveSince: 0, lowest: String(600n * ONE) }))
    await renderSuggestion(100n * ONE)
    expect(savedWatch()).toEqual({})
    expect(host.textContent).toBe("")
  })
})

describe("SavingsDefaultSheet", () => {
  async function renderSheet(main: bigint | undefined, onClose = vi.fn()) {
    act(() => root.render(<SavingsDefaultSheet main={main} onClose={onClose} />))
    await settle()
    return onClose
  }

  it("shows the rate, both fees, the break-even and the net rate for Main's funds over the buffer", async () => {
    await renderSheet(1100n * ONE)
    expect(state.quote).toHaveBeenCalledWith("in", 1000n * ONE)
    const text = host.textContent!
    expect(text).toContain("For the $1,000.00 Main Account holds over that, moved today:")
    expect(text).toContain("Current APY5.0%")
    expect(text).toContain("Fee to move in$2.00")
    expect(text).toContain("Fee to move back out$1.00")
    expect(text).toContain("Earns back both fees inAbout 22 days")
    // (998 × 1.05 − 1) / 1000 − 1 = 4.69%.
    expect(text).toContain("Net rate over 12 months4.7%")
    expect(text).toContain("The rate is variable and set by Sky.")
    expect(text).toContain("Nothing moves until you review and confirm each move.")
  })

  it("prices an example amount when Main holds nothing over the buffer", async () => {
    await renderSheet(50n * ONE)
    expect(state.quote).toHaveBeenCalledWith("in", 1000n * ONE)
    expect(host.textContent).toContain("For $1,000.00 moved today:")
  })

  it("turns suggestions on with the buffer typed, counting Main's time from now", async () => {
    state.storage.set(WATCH_KEY, JSON.stringify({ aboveSince: 0, lowest: String(600n * ONE) }))
    const onClose = await renderSheet(1100n * ONE)
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Keep in Main Account"]')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(input, "abc")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(button("Turn on suggestions")!.disabled).toBe(true)
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(input, "250")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await settle()
    await act(async () => button("Turn on suggestions")!.click())
    expect(state.setConfig).toHaveBeenCalledWith("savingsBuffer", "250")
    expect(state.setConfig).toHaveBeenCalledWith("savingsSuggestions", true)
    expect(savedWatch()).toEqual({})
    expect(onClose).toHaveBeenCalled()
  })

  it("turns suggestions off", async () => {
    state.config.savingsSuggestions = true
    const onClose = await renderSheet(1100n * ONE)
    expect(button("Save")).toBeDefined()
    await act(async () => button("Turn off suggestions")!.click())
    expect(state.setConfig).toHaveBeenCalledWith("savingsSuggestions", false)
    expect(onClose).toHaveBeenCalled()
  })

  it("says when the rate cannot earn the fees back", async () => {
    state.position = { ...state.position, apy: 0 }
    await renderSheet(1100n * ONE)
    expect(host.textContent).toContain("Earns back both fees inNever at this rate")
  })
})
