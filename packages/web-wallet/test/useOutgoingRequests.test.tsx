import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { PaymentRequest, SIPADepositRecord } from "@obsidion/front-core"
const state = vi.hoisted(() => ({
  records: null as PaymentRequest[] | null,
  unavailable: false,
  clock: 0,
  deposits: [] as Pick<SIPADepositRecord, "sipaAddress" | "phase" | "amount">[],
  depositsHydrated: true,
  unlisted: new Set<string>(),
}))
vi.mock("../src/features/requests/useRequestRecords", () => ({ useRequestRecords: () => state }))
vi.mock("../src/features/receive/receiveCode", () => ({
  unlistedCodeRequestIds: () => state.unlisted,
}))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("@obsidion/front-core", async (original) => ({
  ...(await original<typeof import("@obsidion/front-core")>()),
  SIPADepositStore: { get: () => ({}) },
  useCachedRecords: () => ({ records: state.deposits, hydrated: state.depositsHydrated }),
}))
const { useOutgoingRequests } = await import("../src/features/requests/useOutgoingRequests")
let container: HTMLDivElement
let root: Root
function Probe() {
  const outgoing = useOutgoingRequests()
  return (
    <>
      <output data-contacts>{outgoing.contactRequests.map((r) => r.id).join(",")}</output>
      <output data-links>{outgoing.linkRequests.map((r) => r.id).join(",")}</output>
      <output data-ready>{String(outgoing.hydrated)}</output>
      <output data-failed>{String(outgoing.unavailable)}</output>
    </>
  )
}
const render = () => act(async () => root.render(<Probe />))
const value = (name: string) => container.querySelector(`[data-${name}]`)?.textContent
const request = (id: string, extra: Partial<PaymentRequest> = {}): PaymentRequest => ({
  id,
  direction: "outgoing",
  status: "pending",
  kind: "contact",
  contactTag: "ada",
  amount: 12,
  asset: "DAI",
  createdAt: Date.now(),
  ...extra,
})
beforeEach(() => {
  Object.assign(state, {
    records: [],
    unavailable: false,
    clock: 0,
    deposits: [],
    depositsHydrated: true,
    unlisted: new Set(),
  })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
})
it("includes unpaid contacts and links, excluding incoming, terminal, expired, and generic-code requests", async () => {
  state.records = [
    request("contact"),
    request("link", { kind: "link", contactTag: "" }),
    request("incoming", { direction: "incoming" }),
    request("paid", { status: "fulfilled" }),
    request("cancelled", { status: "cancelled" }),
    request("declined", { status: "declined" }),
    request("expired", { expiresAt: Date.now() - 1 }),
    request("generic", { kind: "link", amount: 0 }),
  ]
  state.unlisted.add("generic")
  await render()
  expect([value("contacts"), value("links")]).toEqual(["contact", "link"])
})
it("removes a link from the unpaid count as soon as its payment is detected", async () => {
  state.records = [request("link", { kind: "link", sipaAddress: "0xabc" })]
  state.deposits = [{ sipaAddress: "0xabc", phase: "broadcast", amount: "0" }]
  await render()
  expect(value("links")).toBe("link")
  state.deposits = [{ ...state.deposits[0], phase: "funded", amount: "12" }]
  await render()
  expect(value("links")).toBe("")
})
it("waits for both the requests and deposit records to load", async () => {
  state.records = null
  await render()
  expect(value("ready")).toBe("false")
  state.records = [request("contact")]
  state.depositsHydrated = false
  await render()
  expect([value("ready"), value("contacts")]).toEqual(["false", ""])
  state.depositsHydrated = true
  await render()
  expect([value("ready"), value("contacts")]).toEqual(["true", "contact"])
})
it("reports a failed read and suppresses stale request rows", async () => {
  state.records = [request("contact")]
  state.unavailable = true
  await render()
  expect([value("failed"), value("contacts")]).toEqual(["true", ""])
})
it("refreshes expired requests with the shared expiry clock", async () => {
  vi.useFakeTimers()
  state.records = [request("contact", { expiresAt: Date.now() + 1_000 })]
  await render()
  expect(value("contacts")).toBe("contact")
  vi.setSystemTime(Date.now() + 1_001)
  state.clock++
  await render()
  expect(value("contacts")).toBe("")
})
