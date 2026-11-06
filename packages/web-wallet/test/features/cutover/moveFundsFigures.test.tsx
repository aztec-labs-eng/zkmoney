/** The move-funds sheet lists Invest only when an Invest holding moves. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { act } from "react"
import { createRoot } from "react-dom/client"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { MoveFundsSheet } = await import("../../../src/features/cutover/sheets")

let root: Root | undefined
afterEach(() => {
  act(() => root?.unmount())
  document.body.innerHTML = ""
})

const rows = (invest?: string) => {
  const host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  act(() =>
    root!.render(
      <MemoryRouter>
        <MoveFundsSheet
          figures={{ total: "$6", spendable: "$1", savings: "$2", ...(invest ? { invest } : {}) }}
          approvals={1}
          onConfirm={() => {}}
          onClose={() => {}}
        />
      </MemoryRouter>,
    ),
  )
  return document.body.textContent ?? ""
}

describe("MoveFundsSheet figures", () => {
  it.each([
    [undefined, false],
    ["$3", true],
  ])("with Invest %s lists it: %s", (invest, listed) => {
    const text = rows(invest)
    expect(text).toContain("Savings")
    expect(text.includes("Invest")).toBe(listed)
  })
})
