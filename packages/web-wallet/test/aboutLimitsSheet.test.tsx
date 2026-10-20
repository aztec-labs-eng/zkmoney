import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AllowanceSnapshot } from "@obsidion/front-core"
import type { AboutLimitsFacts } from "../src/features/limits/aboutLimitsView"
import * as copy from "../src/features/limits/limitsCopy"

vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Icon: ({ name }: { name: string }) => <svg data-icon={name} />,
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
}))
const allowance = vi.hoisted(() => ({
  snapshot: { status: "loading", scope: "s" } as unknown,
  refresh: vi.fn(),
}))
vi.mock("../src/features/allowance/useSponsoredAllowance", () => ({
  useSponsoredAllowance: () => ({ snapshot: allowance.snapshot, refresh: allowance.refresh }),
}))

const { LimitsInfoButton, AboutLimitsSheet, WalletAboutLimitsSheet } = await import(
  "../src/features/limits/AboutLimitsSheet"
)

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  allowance.refresh.mockReset()
  allowance.snapshot = { status: "loading", scope: "s" }
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const facts: AboutLimitsFacts = {
  product: {
    deposit: { maximumUsd: "2500" },
    withdrawal: { maximumUsd: "2500" },
    send: { maximumUsd: "2500" },
  },
  sponsorship: { state: "loading" },
}
const dialog = () =>
  document.querySelector<HTMLDialogElement>(`dialog[aria-label="${copy.SHEET_TITLE}"]`)
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe("AboutLimitsSheet", () => {
  it("opens as a named dialog holding both sections", async () => {
    await act(async () => root.render(<AboutLimitsSheet facts={facts} onClose={vi.fn()} />))
    expect(dialog()?.open).toBe(true)
    expect(dialog()?.contains(byTestId("about-limits-sheet"))).toBe(true)
    expect(document.querySelectorAll('[data-testid="about-limits-sheet"] section')).toHaveLength(2)
  })

  it("closes with Escape and with the Close button", async () => {
    const onClose = vi.fn()
    await act(async () => root.render(<AboutLimitsSheet facts={facts} onClose={onClose} />))
    await act(async () => {
      dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    await act(async () =>
      dialog()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click(),
    )
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it("keeps Tab inside the sheet", async () => {
    await act(async () => root.render(<AboutLimitsSheet facts={facts} onClose={vi.fn()} />))
    const close = dialog()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!
    byTestId("about-limits-more")!.focus()
    await act(async () => {
      dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
    })
    expect(document.activeElement).toBe(close)
  })
})

describe("WalletAboutLimitsSheet", () => {
  it("reads the allowance again on opening", async () => {
    allowance.snapshot = {
      status: "ready",
      scope: "s",
      read: {
        fpcAddress: "0xfpc",
        railId: 1,
        allowance: { subscribed: false, uses: 0, maxTx: 100, refillPeriod: 86_400 },
      },
      state: { kind: "not-subscribed", maxTx: 100, renews: true },
      refreshing: false,
    } satisfies AllowanceSnapshot
    await act(async () => root.render(<WalletAboutLimitsSheet onClose={vi.fn()} />))
    expect(allowance.refresh).toHaveBeenCalledTimes(1)
    expect(byTestId("about-limits-operation")?.textContent).toContain(copy.LIMIT_FEES_NOTE)
    expect(byTestId("about-limits-sponsorship")?.dataset.state).toBe("not-subscribed")
  })

  it("retries a failed allowance read from the sheet", async () => {
    allowance.snapshot = { status: "unavailable", scope: "s", error: new Error("pxe") }
    await act(async () => root.render(<WalletAboutLimitsSheet onClose={vi.fn()} />))
    await act(async () => byTestId("about-limits-sponsorship-retry")!.click())
    expect(allowance.refresh).toHaveBeenCalledTimes(2)
  })

  it("says the allowance needs an account where there is none", async () => {
    await act(async () => root.render(<WalletAboutLimitsSheet account={false} onClose={vi.fn()} />))
    expect(allowance.refresh).not.toHaveBeenCalled()
    expect(byTestId("about-limits-sponsorship")?.dataset.state).toBe("no-account")
  })
})

describe("LimitsInfoButton", () => {
  it("opens the sheet on its topic and returns focus to the button on Escape", async () => {
    await act(async () =>
      root.render(<LimitsInfoButton topic="sponsorship" label="About sponsored transactions" />),
    )
    const button = byTestId("about-limits-link")!
    expect(button.tagName).toBe("BUTTON")
    expect(button.getAttribute("aria-label")).toBe("About sponsored transactions")
    button.focus()
    await act(async () => button.click())
    expect(dialog()?.open).toBe(true)
    expect(byTestId("about-limits-sponsorship-toggle")!.getAttribute("aria-expanded")).toBe("true")
    expect(byTestId("about-limits-operation-toggle")!.getAttribute("aria-expanded")).toBe("false")
    await act(async () => {
      dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(button)
  })
})
