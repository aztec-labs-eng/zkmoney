import { cardCopy } from "@obsidion/wallet-features/card/card.copy"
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

it("opens contextual actions from the overview without submitting a command", () => {
  const open = vi.fn()
  const submit = vi.fn()
  show({ open, submit })
  expect(host.querySelector("nav")).toBeNull()
  const destinations = ["controls", "application", "dispute", "recovery", "migration"]
  for (const panel of destinations) {
    const row = host.querySelector(`[data-testid="card-open-${panel}"] button`) as HTMLButtonElement
    expect(row).not.toBeNull()
    act(() => row.click())
    expect(open).toHaveBeenLastCalledWith(panel)
  }
  act(() => (host.querySelector('[data-testid="card-add-funds"]') as HTMLButtonElement).click())
  expect(open).toHaveBeenLastCalledWith("fund")
  act(() => (host.querySelector('[data-testid="card-withdraw"]') as HTMLButtonElement).click())
  expect(open).toHaveBeenLastCalledWith("withdraw")
  expect(submit).not.toHaveBeenCalled()
})

it("offers back navigation and original-request reconciliation while controls stay blocked", () => {
  const open = vi.fn()
  const check = vi.fn()
  const submit = vi.fn()
  show({
    state: { panel: "controls", phase: "unknown", requestRef: "same-request" },
    enabled: true,
    open,
    check,
    submit,
  })
  const back = host.querySelector(
    `button[aria-label="${cardCopy.backToCard}"]`,
  ) as HTMLButtonElement
  act(() => back.click())
  expect(open).toHaveBeenCalledWith("overview")
  const recovery = host.querySelector('[role="status"] button') as HTMLButtonElement
  act(() => recovery.click())
  expect(check).toHaveBeenCalledOnce()
  expect(host.querySelector("input:not(:disabled)")).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

it("puts saved application recovery before the unavailable submission boundary", () => {
  const id = "d1a6f0a4-8000-4000-8000-000000000001"
  show({
    state: { panel: "application", phase: "idle" },
    connected: true,
    applications: {
      status: "ready",
      refreshing: false,
      value: [
        { id, status: "unknown", local_revision: "1", updated_at: "2026-12-18T10:00:00.000Z" },
      ],
    },
  })
  const record = host.querySelector(`[data-record-id="${id}"]`)!
  const boundary = host.querySelector("aside")!
  expect(record.compareDocumentPosition(boundary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(boundary.querySelector("button")?.disabled).toBe(true)
})

it("keeps the selected usable card and exact cap fields through shared wallet controls", () => {
  const submit = vi.fn()
  const card = {
    id: "card-1",
    status: "active",
    user_lock_desired: false,
    provider_restriction: "none" as const,
    user_intent_revision: "1",
  }
  show({
    state: { panel: "controls", phase: "idle" },
    enabled: true,
    submit,
    snapshot: {
      holderStatus: "active",
      cards: [card, { ...card, id: "card-2" }, { ...card, id: "closed", status: "closed" }],
      vaults: [],
      caps: null,
      capsEffective: null,
      capsConfirmed: null,
    },
  })
  const select = host.querySelector("select")!
  expect([...select.options].map((option) => option.value)).toEqual(["card-1", "card-2"])
  act(() => {
    select.value = "card-2"
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  act(() => (host.querySelector('[data-testid="card-lock"]') as HTMLButtonElement).click())
  expect(submit).toHaveBeenLastCalledWith("lock", { cardId: "card-2" })
  const values = ["12.34", "56.78"]
  const inputs = host.querySelectorAll("input")
  inputs.forEach((input, index) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        values[index],
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    }),
  )
  const caps = host.querySelector('[data-testid="card-caps-submit"]') as HTMLButtonElement
  expect(caps.disabled).toBe(false)
  act(() => caps.click())
  expect(submit).toHaveBeenLastCalledWith("caps", {
    cardId: "card-2",
    perTransaction: values[0],
    perDay: values[1],
  })
})
