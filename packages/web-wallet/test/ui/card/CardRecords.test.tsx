import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { CardRecords } from "../../../src/ui/card/CardRecords/CardRecords"

const id = "d1a6f0a4-8000-4000-8000-000000000001"
const transaction = "d1a6f0a4-8000-4000-8000-000000000002"
const record = {
  id,
  status: "unknown",
  local_revision: "2",
  updated_at: "2026-12-18T10:00:00.000Z",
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

it.each(["pending", "submitted", "unknown", "correction", "approved", "rejected"])(
  "restores a %s application without enabling a second submission",
  (status) => {
    const refresh = vi.fn()
    act(() =>
      root.render(
        <CardRecords
          kind="application"
          connected
          records={{ status: "ready", refreshing: false, value: [{ ...record, status }] }}
          refresh={refresh}
        />,
      ),
    )
    expect(host.querySelector("article")?.getAttribute("data-record-id")).toBe(id)
    expect(host.querySelector("h4")?.textContent).not.toBe("")
    expect(host.querySelector("time")?.getAttribute("dateTime")).toBe(record.updated_at)
    expect(host.querySelector("input,select,textarea")).toBeNull()
    const buttons = host.querySelectorAll("button")
    expect(buttons).toHaveLength(1)
    act(() => buttons[0].click())
    expect(refresh).toHaveBeenCalledOnce()
  },
)

it.each(["requested", "submitted", "unknown", "open", "resolved", "rejected"])(
  "restores a %s dispute under its original transaction",
  (status) => {
    act(() =>
      root.render(
        <CardRecords
          kind="dispute"
          connected
          records={{
            status: "ready",
            refreshing: false,
            value: [{ ...record, status, transaction_id: transaction }],
          }}
          refresh={vi.fn()}
        />,
      ),
    )
    expect(host.querySelector("article")?.getAttribute("data-record-id")).toBe(id)
    expect([...host.querySelectorAll("dd")].map((node) => node.textContent)).toContain(transaction)
    expect(host.querySelectorAll("button")).toHaveLength(1)
  },
)

it("keeps a saved record visible when refresh fails", () => {
  act(() =>
    root.render(
      <CardRecords
        kind="application"
        connected
        records={{
          status: "ready",
          refreshing: false,
          error: new Error("offline"),
          value: [record],
        }}
        refresh={vi.fn()}
      />,
    ),
  )
  expect(host.querySelector('[role="alert"]')).not.toBeNull()
  expect(host.querySelector("article")?.getAttribute("data-record-id")).toBe(id)
  expect(host.querySelector("button")?.disabled).toBe(false)
})

it("shows loading without a false empty result and prevents duplicate refresh", () => {
  act(() =>
    root.render(
      <CardRecords
        kind="application"
        connected
        records={{ status: "pending", refreshing: true }}
        refresh={vi.fn()}
      />,
    ),
  )
  expect(host.querySelector('[role="status"]')).not.toBeNull()
  expect(host.querySelector("article")).toBeNull()
  expect(host.querySelector("button")?.disabled).toBe(true)
})

it("does not interpret an unknown provider status as a successful outcome", () => {
  act(() =>
    root.render(
      <CardRecords
        kind="dispute"
        connected
        records={{
          status: "ready",
          refreshing: false,
          value: [{ ...record, status: "__proto__", transaction_id: transaction }],
        }}
        refresh={vi.fn()}
      />,
    ),
  )
  expect(host.querySelector("h4")?.textContent).not.toBe("")
  expect(host.querySelector("h4")?.textContent).not.toBe("__proto__")
  expect(host.querySelector("article")?.getAttribute("data-record-id")).toBe(id)
})
