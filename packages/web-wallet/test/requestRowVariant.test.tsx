import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RequestRowView } from "@obsidion/front-core"
import { ActivityRowVariantContext, type ActivityListRowVariant } from "@obsidion/web-ds"
import { RequestRow } from "../src/ui/screens/useActivityEntries"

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

const row: RequestRowView = {
  id: "request", kind: "incoming", counterparty: "@Ada", contactTag: "ada",
  amount: "-$1234.50", amountValue: 1234.5, statusLabel: "You owe",
  timestampMs: 1, direction: "out",
}
const render = (variant: ActivityListRowVariant, request = row) => act(() => root.render(
  <ActivityRowVariantContext.Provider value={variant}>
    <RequestRow row={request} reminded={false} onDecline={vi.fn()} onSend={vi.fn()}
      onCancel={vi.fn()} onRemind={vi.fn()} onOpen={vi.fn()} />
  </ActivityRowVariantContext.Provider>,
))

describe("RequestRow variants", () => {
  it.each(["compact", "split", "card"] as const)("shows unpaid links as requests, not credits, in %s", (variant) => {
    const link: RequestRowView = {
      ...row, kind: "outgoingLink", counterparty: "Requested via link", contactTag: undefined,
      amount: "+$1234.50", statusLabel: "Unpaid", direction: "in",
    }
    render(variant, link)
    expect(host.querySelector(".zkm-activity-row__name")?.textContent).toBe("Requested via link")
    const amount = host.querySelector<HTMLElement>(".zkm-activity-row__amount")!
    expect(amount.textContent).toBe("$1,234.50")
    expect(amount.style.color).toBe("")
    expect(host.textContent).toContain("Unpaid")

    render(variant, { ...link, amount: "Any amount", amountValue: 0 })
    expect(host.querySelector(".zkm-activity-row__amount")?.textContent).toBe("Any amount")
    expect(host.querySelector<HTMLElement>(".zkm-activity-row__amount")?.style.color).toBe("")
  })

  it("formats Home's amount from data and leaves its actions to the detail", () => {
    render("compact")
    expect(host.querySelector(".zkm-activity-row__amount")?.textContent).toBe("$1,234.50")
    expect(host.querySelector(".zkm-activity-row__actions")).toBeNull()
    expect(host.querySelector(".zkm-activity-row__name-badge")).toBeNull()
    render("compact", { ...row, amountValue: 0, amount: "+Any amount" })
    expect(host.querySelector(".zkm-activity-row__amount")?.textContent).toBe("Any amount")
  })

  it.each(["card", "split"] as const)("preserves signed amounts and actions for %s", (variant) => {
    render(variant)
    expect(host.querySelector(".zkm-activity-row__amount")?.textContent).toBe("-$1234.50")
    expect(host.querySelector(".zkm-activity-row__name-badge")?.textContent).toBe("Requested")
    expect(host.querySelector(variant === "split" ? ".zkm-activity-row__more" : ".zkm-activity-row__actions"))
      .not.toBeNull()
  })
})
