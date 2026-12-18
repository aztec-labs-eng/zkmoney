import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  CardWorkspace,
  type CardWorkspaceProps,
} from "../../../src/ui/card/CardWorkspace/CardWorkspace"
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
    "renders %s without inventing a balance",
    (phase) => {
      show({ state: { panel: "overview", phase, operation: "op-1" } })
      expect(host.querySelector('[role="status"]')).not.toBeNull()
      expect(host.querySelector("strong")?.textContent).not.toMatch(/[0-9]/)
    },
  )
  it.each([
    "application",
    "fund",
    "withdraw",
    "independent",
    "dispute",
    "recovery",
    "migration",
  ] as const)("marks %s unavailable and exposes no active submission", (panel) => {
    show({ state: { panel, phase: "idle" } })
    expect(host.querySelector('[role="status"]')).not.toBeNull()
    expect(host.querySelector("section button:disabled")).not.toBeNull()
    expect(
      host.querySelector("section input:not(:disabled),section select:not(:disabled)"),
    ).toBeNull()
    expect(host.querySelector('input[type="checkbox"]')).toBeNull()
    expect(props.submit).not.toHaveBeenCalled()
  })
  it("keeps locally enforced, last confirmed, and requested caps separate", () => {
    show({
      state: { panel: "controls", phase: "idle" },
      snapshot: {
        holderStatus: "active",
        cards: [],
        vaults: [],
        capsEffective: { perTransaction: "100", perDay: "200" },
        capsConfirmed: { revision: "1", perTransaction: "300", perDay: "400" },
        caps: { revision: "2", perTransaction: "500", perDay: "600", processorStatus: "pending" },
      },
    })
    const amounts = (kind: string) =>
      [...host.querySelectorAll(`[data-testid="card-caps-${kind}"] dd`)].map((entry) =>
        parseFloat(entry.textContent ?? ""),
      )
    expect(amounts("effective")).toEqual([1, 2])
    expect(amounts("confirmed")).toEqual([3, 4])
    expect(amounts("requested")).toEqual([5, 6])
  })
  it("shows a typed command failure", () => {
    show({ state: { panel: "controls", phase: "refused", failure: { code: "account.locked" } } })
    expect(host.querySelector('[role="alert"]')?.getAttribute("data-error-code")).toBe(
      "account.locked",
    )
  })
})
