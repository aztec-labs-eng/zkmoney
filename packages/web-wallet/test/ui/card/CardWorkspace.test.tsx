import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CardWorkspace, type CardWorkspaceProps } from "../../../src/ui/card/CardWorkspace/CardWorkspace"
import { cardCopy } from "@obsidion/wallet-features/card/card.copy"
const props: CardWorkspaceProps = {
  state: { panel: "overview", phase: "idle" },
  fresh: false,
  decimals: 2,
  symbol: "USD",
  enabled: false,
  open: vi.fn(),
  submit: vi.fn(),
  check: vi.fn(),
}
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
const show = (overrides: Partial<CardWorkspaceProps>) =>
  act(() => root.render(<CardWorkspace {...props} {...overrides} />))
describe("card workspace", () => {
  it.each(["unknown", "pending", "completed", "refused"] as const)(
    "renders %s without inventing a finalized balance",
    (phase) => {
      show({ state: { panel: "overview", phase, operation: "op-1" } })
      expect(host.querySelector('[role="status"]')).not.toBeNull()
      expect(host.textContent).toContain(cardCopy.balance)
      expect(host.querySelector("strong")?.textContent).toBe("Unavailable")
    },
  )
  it("keeps application submission gated until identity support and agreement acceptance", () => {
    show({ state: { panel: "application", phase: "idle" } })
    act(() => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    expect(
      [...host.querySelectorAll("button")].find(
        (b) => b.textContent === "Verify identity and apply",
      )?.disabled,
    ).toBe(true)
  })
  it("offers the independent route with 35 days and no support approval", () => {
    show({ state: { panel: "independent", phase: "idle" } })
    expect(host.textContent).toContain(cardCopy.independentDetail)
  })
})
