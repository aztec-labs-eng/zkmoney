import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { PaymentRequest } from "@obsidion/front-core"
const state = vi.hoisted(() => ({
  incoming: [] as PaymentRequest[],
  outgoing: [] as PaymentRequest[],
  hydrated: true,
  unavailable: false,
}))
vi.mock("../src/features/requests/useIncomingRequests", () => ({
  useIncomingRequests: () => ({
    requests: state.incoming,
    hydrated: state.hydrated,
    unavailable: state.unavailable,
  }),
}))
vi.mock("../src/features/requests/useOutgoingRequests", () => ({
  useOutgoingRequests: () => ({
    requests: state.outgoing,
    hydrated: state.hydrated,
    unavailable: state.unavailable,
  }),
}))
const { PaymentRequestsSummary } = await import("../src/features/requests/PaymentRequestsSummary")
const request = (id: number): PaymentRequest => ({
  id: String(id),
  contactTag: "ada",
  amount: 12,
  asset: "DAI",
  direction: "incoming",
  status: "pending",
  createdAt: 1,
})
const records = (count: number) => Array.from({ length: count }, (_, i) => request(i))
function Where() {
  return <output>{useLocation().pathname}</output>
}
let container: HTMLDivElement
let root: Root
const render = () =>
  act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/payments"]}>
        <Routes>
          <Route path="/payments" element={<PaymentRequestsSummary />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    ),
  )
beforeEach(() => {
  state.incoming = []
  state.outgoing = []
  state.hydrated = true
  state.unavailable = false
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})
it.each([
  ["Incoming requests", "/payments/requests"],
  ["Outgoing requests", "/payments/requests/outgoing"],
])("keeps the %s count linked to its own list", async (title, path) => {
  state.incoming = records(1)
  state.outgoing = records(1)
  await render()
  const button = [...container.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === `${title}, 1 pending`,
  )!
  await act(async () => button.click())
  expect(container.querySelector("output")?.textContent).toBe(path)
})
it.each(["loading", "failed"])(
  "shows a single %s status without claiming the requests are empty",
  async (mode) => {
    state.hydrated = mode !== "loading"
    state.unavailable = mode === "failed"
    await render()
    expect(container.querySelectorAll("p")).toHaveLength(1)
    expect(container.textContent).toContain(
      mode === "loading" ? "Loading requests…" : "Requests can't be loaded right now.",
    )
    expect(container.textContent).not.toContain("You have no active requests.")
  },
)
