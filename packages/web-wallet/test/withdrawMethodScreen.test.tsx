/**
 * The Withdraw entry point is a chooser: one card per shortcut, the privacy primer shown until
 * dismissed for good, and a contact's Withdraw button (which arrives with a recipient) skipping
 * straight to the address form.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const analytics = vi.hoisted(() => ({ fireEvent: vi.fn() }))
vi.mock("../src/lib/analytics", () => analytics)
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {title}
    </button>
  ),
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick?: () => void }) => (
    <button type="button" aria-label={ariaLabel} onClick={onClick} />
  ),
}))

const { WithdrawMethodScreen, isWithdrawPrivacyPrimerHidden } = await import(
  "../src/features/withdraw/WithdrawMethodScreen"
)
const { WITHDRAW_METHODS } = await import("../src/features/withdraw/withdrawMethods")

function Location() {
  const location = useLocation()
  return (
    <output data-testid="location">
      {location.pathname}|{JSON.stringify(location.state ?? null)}
    </output>
  )
}

describe("WithdrawMethodScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (entry: { pathname: string; state?: unknown } = { pathname: "/withdraw" }) =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={[entry]}>
          <Location />
          <Routes>
            <Route path="/withdraw" element={<WithdrawMethodScreen />} />
            <Route path="/withdraw/:method" element={null} />
          </Routes>
        </MemoryRouter>,
      )
    })
  const location = () => document.querySelector('[data-testid="location"]')!.textContent
  const cards = () => Array.from(document.querySelectorAll(".ww-wmethod")) as HTMLButtonElement[]
  const click = (el: Element | null | undefined) =>
    act(async () => {
      expect(el).toBeTruthy()
      el!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

  beforeEach(() => {
    localStorage.clear()
    analytics.fireEvent.mockClear()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("lists every method with the fresh address recommended", async () => {
    await render()
    expect(cards().map((c) => c.querySelector("b")?.textContent)).toEqual(
      WITHDRAW_METHODS.map((m) => m.title),
    )
    expect(document.querySelectorAll(".ww-wmethod--recommended")).toHaveLength(1)
    expect(document.body.textContent).toContain("Recommended")
    expect(document.body.textContent).toContain("Higher privacy")
  })

  it("routes a picked card to its form and reports the pick", async () => {
    await render()
    // By title, not by index: the catalog's length is its own business.
    const etherfi = cards().findIndex(
      (c) => c.querySelector("b")?.textContent === "Fund an EtherFi Account",
    )
    await click(cards()[etherfi])
    expect(location()).toBe("/withdraw/etherfi|null")
    expect(analytics.fireEvent).toHaveBeenCalledWith("withdraw_method_selected", {
      method: "etherfi",
    })
  })

  it("shows the privacy primer until dismissed for good", async () => {
    await render()
    expect(document.body.textContent).toContain("private by default")
    await click(
      Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Got it!"),
    )
    expect(document.body.textContent).not.toContain("private by default")
    expect(isWithdrawPrivacyPrimerHidden()).toBe(true)

    await act(async () => root.unmount())
    root = createRoot(container)
    await render()
    expect(document.body.textContent).not.toContain("private by default")
  })

  it("keeps showing the primer when the user unticks 'don't show this again'", async () => {
    await render()
    const checkbox = document.querySelector('input[type="checkbox"]') as HTMLInputElement
    await click(checkbox)
    await click(
      Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Got it!"),
    )
    expect(isWithdrawPrivacyPrimerHidden()).toBe(false)
  })

  it("hands a prefilled recipient straight to the address form, state intact", async () => {
    const state = { recipient: "0x1111111111111111111111111111111111111111", alias: "Ada" }
    await render({ pathname: "/withdraw", state })
    expect(location()).toBe(`/withdraw/address|${JSON.stringify(state)}`)
    expect(cards()).toHaveLength(0)
  })
})
