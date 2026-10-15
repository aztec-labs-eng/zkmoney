/** /activity shows the account Home's "View all" came from: Savings' feed with `?account=savings`. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  Icon: ({ name }: { name: string }) => <i data-icon={name} />,
}))
vi.mock("../src/features/requests/RequestsUnavailableNotice", () => ({
  RequestsUnavailableNotice: () => <p>Requests unavailable</p>,
}))
vi.mock("../src/ui/screens/useActivityEntries", () => ({
  useActivityEntries: () => ({
    entries: [
      { id: "main", ts: 1, direction: "in", pending: false, node: <div key="m">Main row</div> },
    ],
    savingsEntries: [
      { id: "move", ts: 1, direction: "in", pending: false, node: <div key="s">Savings row</div> },
    ],
    hydrated: true,
    savingsHydrated: true,
    requestsUnavailable: true,
    detailModals: null,
  }),
}))
const { ActivityScreen } = await import("../src/ui/screens/ActivityScreen")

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
const open = (path: string) =>
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <ActivityScreen />
      </MemoryRouter>,
    ),
  )

describe("ActivityScreen account", () => {
  it("lists the Savings account's moves for ?account=savings, and Main's feed otherwise", () => {
    open("/activity?account=savings")
    expect(host.textContent).toContain("Savings activity")
    expect(host.textContent).toContain("Savings row")
    expect(host.textContent).not.toContain("Main row")
    expect(host.textContent).not.toContain("Requests unavailable")
    // A router keeps its first location: a fresh mount for the plain path.
    act(() => root.unmount())
    root = createRoot(host)
    open("/activity")
    expect(host.textContent).toContain("Main row")
    expect(host.textContent).not.toContain("Savings row")
  })
})
