/**
 * The inbox hook leaves out requests a send already answered, like Activity does, lists nothing
 * while it cannot check the sends, and drops a request when it expires.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { ContactRow, PaymentRequest, Transaction } from "@obsidion/front-core"

const state = vi.hoisted(() => ({
  allowed: true,
  requestsFailed: false,
  contacts: [] as ContactRow[],
  contactsHydrated: true,
  contactsFailed: false,
  requests: [] as PaymentRequest[],
  transactions: (async () => []) as () => Promise<Transaction[]>,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useConfigValue: () => ({ value: state.allowed, setValue: vi.fn() }),
  useContactsDirectory: () => ({
    contacts: state.contacts,
    hydrated: state.contactsHydrated,
    failed: state.contactsFailed,
  }),
  RequestStorage: {
    get: () => ({
      list: async () => {
        if (state.requestsFailed) throw new Error("Request read failed")
        return state.requests
      },
      subscribe: () => () => {},
    }),
  },
  TransactionStorage: { get: () => ({ getTransactions: () => state.transactions() }) },
}))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))

const { globalEventEmitter } = await import("@obsidion/front-core")
const { useIncomingRequests } = await import("../src/features/requests/useIncomingRequests")

const mina: ContactRow = {
  id: "mina",
  name: "mina",
  tag: "mina",
  address: `0x${"0a".repeat(32)}`,
  addressKind: "aztec-l2",
}
const request: PaymentRequest = {
  id: "req-mina",
  contactTag: "mina",
  amount: 12,
  asset: "DAI",
  direction: "incoming",
  status: "pending",
  createdAt: Date.now() - 60_000,
  kind: "contact",
}
const sendFor = (status: "pending" | "success" | "failed") =>
  ({ action: "send", status, requestId: request.id } as unknown as Transaction)

function Probe() {
  const incoming = useIncomingRequests()
  const { otherRequests: requests, unavailable } = incoming
  return (
    <>
      <output>{requests.map((r) => r.id).join(",")}</output>
      <data>{String(unavailable)}</data>
      <output data-contacts>{incoming.contactRequests.map((r) => r.id).join(",")}</output>
      <output data-others>{incoming.otherRequests.map((r) => r.id).join(",")}</output>
      <output data-count>{incoming.requests.length}</output>
      <output data-hydrated>{String(incoming.hydrated)}</output>
      <output data-unavailable>{String(incoming.unavailable)}</output>
    </>
  )
}

let container: HTMLDivElement
let root: Root
const render = () => act(async () => root.render(<Probe />))
const listed = () => container.querySelector("output")!.textContent
const unavailable = () => container.querySelector("data")!.textContent
const refresh = () => act(async () => globalEventEmitter.emitTransactionsUpdated())
const failingRead = async (): Promise<Transaction[]> => {
  throw new Error("transaction read failed")
}

beforeEach(() => {
  state.allowed = true
  state.requestsFailed = false
  state.contacts = [mina]
  state.contactsHydrated = true
  state.contactsFailed = false
  state.requests = [request]
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each(["pending", "success"] as const)(
  "keeps a request a %s send answered out after its contact is removed, until the send fails",
  async (status) => {
    let transactions = [sendFor(status)]
    state.transactions = async () => transactions
    await render()
    expect(listed()).toBe("")

    state.contacts = []
    await render()
    expect(listed()).toBe("")

    transactions = [sendFor("failed")]
    await refresh()
    expect(listed()).toBe(request.id)
  },
)

it("lists nothing before the transactions load", async () => {
  state.contacts = []
  state.transactions = () => new Promise(() => {})
  await render()
  expect(listed()).toBe("")
})

it("lists nothing and reports unavailable when the first read fails, then recovers on retry", async () => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
  state.contacts = []
  state.transactions = failingRead
  await render()
  expect([listed(), unavailable()]).toEqual(["", "true"])

  state.transactions = async () => []
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect([listed(), unavailable()]).toEqual([request.id, "false"])
})

it.each(["pending", "success"] as const)(
  "keeps a request a %s send answered hidden through a failed refresh and after recovery",
  async (status) => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    state.contacts = []
    let read: () => Promise<Transaction[]> = async () => [sendFor(status)]
    state.transactions = () => read()
    await render()
    expect([listed(), unavailable()]).toEqual(["", "false"])

    read = failingRead
    await refresh()
    expect([listed(), unavailable()]).toEqual(["", "true"])

    read = async () => [sendFor(status)]
    await refresh()
    expect([listed(), unavailable()]).toEqual(["", "false"])
  },
)

it("stops retrying once unmounted, even when a read fails after the unmount", async () => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
  let reject!: (error: Error) => void
  const read = vi.fn(() => new Promise<Transaction[]>((_, rejectRead) => (reject = rejectRead)))
  state.transactions = read
  await render()
  await act(async () => root.unmount())
  await act(async () => reject(new Error("transaction read failed")))
  await act(() => vi.advanceTimersByTimeAsync(20_000))
  expect(read).toHaveBeenCalledOnce()
  root = createRoot(container)
})

it("coalesces invalidations and suppresses the invalidated read until a current read lands", async () => {
  state.contacts = []
  const reads: Array<(rows: Transaction[]) => void> = []
  state.transactions = () => new Promise((resolve) => reads.push(resolve))
  await render()
  await refresh()
  expect(reads).toHaveLength(1)
  await act(async () => reads[0]!([]))
  expect(listed()).toBe("")
  await act(async () => reads[1]!([sendFor("pending")]))
  expect(listed()).toBe("")
})

it("reports unavailable while the contacts cannot be read", async () => {
  state.contacts = []
  state.contactsHydrated = false
  state.contactsFailed = true
  state.transactions = async () => []
  await render()
  expect([listed(), unavailable()]).toEqual(["", "true"])
})

it("lists nothing and reports unavailable when a contacts read fails after one succeeded, until a read lands", async () => {
  state.contacts = []
  state.transactions = async () => []
  await render()
  expect([listed(), unavailable()]).toEqual([request.id, "false"])

  state.contactsFailed = true
  await render()
  expect([listed(), unavailable()]).toEqual(["", "true"])

  state.contactsFailed = false
  await render()
  expect([listed(), unavailable()]).toEqual([request.id, "false"])
})

it("drops a request when it expires, with no other update", async () => {
  vi.useFakeTimers()
  state.contacts = []
  state.transactions = async () => []
  state.requests = [{ ...request, expiresAt: Date.now() + 1_000 }]
  await render()
  expect(listed()).toBe(request.id)

  await act(() => vi.advanceTimersByTimeAsync(1_001))
  expect(listed()).toBe("")
})

const value = (name: string) => container.querySelector(`[data-${name}]`)?.textContent

it("counts only pending, unexpired, unanswered incoming requests in their groups", async () => {
  state.transactions = async () => [
    { action: "send", status: "pending", requestId: "answered" } as unknown as Transaction,
  ]
  state.requests = [
    request,
    { ...request, id: "stranger", contactTag: "outsider" },
    { ...request, id: "expired", expiresAt: Date.now() - 1 },
    { ...request, id: "declined", status: "declined" },
    { ...request, id: "outgoing", direction: "outgoing" },
    { ...request, id: "answered" },
  ]
  await render()
  expect([value("contacts"), value("others"), value("count")]).toEqual([
    request.id,
    "stranger",
    "2",
  ])
})

it("keeps contact requests visible when requests from others are disabled", async () => {
  state.transactions = async () => []
  state.requests = [request, { ...request, id: "stranger", contactTag: "outsider" }]
  state.allowed = false
  await render()
  expect([value("contacts"), value("others"), value("count")]).toEqual([request.id, "", "1"])
})

it("moves auto-added senders to Others until explicitly added as a contact", async () => {
  state.transactions = async () => []
  state.contacts = [{ ...mina, autoAdded: true }]
  await render()
  expect([value("contacts"), value("others")]).toEqual(["", request.id])
  state.contacts = [mina]
  await render()
  expect([value("contacts"), value("others")]).toEqual([request.id, ""])
})

it("distinguishes an unread inbox from an empty inbox", async () => {
  state.transactions = () => new Promise(() => {})
  await render()
  expect(value("hydrated")).toBe("false")
})

it("reports and retries request-storage failures instead of presenting an empty inbox", async () => {
  vi.useFakeTimers()
  state.transactions = async () => []
  state.requestsFailed = true
  await render()
  expect(value("unavailable")).toBe("true")
  state.requestsFailed = false
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect([value("unavailable"), value("hydrated"), value("contacts")]).toEqual([
    "false",
    "true",
    request.id,
  ])
})
