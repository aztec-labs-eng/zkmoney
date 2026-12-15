/** The transactions sheet lists the feed by day. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { act } from "react"
import type { Root } from "react-dom/client"
import { uiRoot } from "../../support/uiRoot"
import { MemoryRouter } from "react-router-dom"
import { transactionsCopy } from "@obsidion/wallet-features/cutover/cutoverCopy"

vi.mock("../../../../wallet-features/src/flows/operations/useOperations", () => ({
  useLeavingLosesTransaction: () => false,
}))
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { TransactionsSheet } = await import("../../../src/ui/cutover/TransactionsSheet")

let root: Root | undefined
afterEach(() => {
  act(() => root?.unmount())
  document.body.innerHTML = ""
})
const mount = (node: React.ReactNode) => {
  const host = document.body.appendChild(document.createElement("div"))
  root = uiRoot(host)
  act(() => root!.render(<MemoryRouter>{node}</MemoryRouter>))
  return host
}

describe("TransactionsSheet", () => {
  it("lists the rows under their day, and says when there are none", () => {
    mount(
      <TransactionsSheet
        hydrated
        groups={[
          {
            label: "Today",
            rows: [<p key="a">@cyphergirl −$45</p>, <p key="b">@niall +$34.87</p>],
          },
          { label: "Yesterday", rows: [<p key="c">Metamask +$89.12</p>] },
        ]}
        onClose={() => {}}
      />,
    )
    const text = document.body.textContent ?? ""
    expect(text.indexOf("Today")).toBeLessThan(text.indexOf("@cyphergirl"))
    expect(text.indexOf("Yesterday")).toBeLessThan(text.indexOf("Metamask"))
    act(() => root?.unmount())
    mount(<TransactionsSheet hydrated groups={[]} onClose={() => {}} />)
    expect(document.body.textContent).toContain(transactionsCopy.empty)
  })
})
