/**
 * The inbox hook leaves out requests a send already answered, like Activity does, lists nothing
 * while it cannot read the contacts, and drops a request when it expires.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { ContactRow, PaymentRequest, Transaction } from "@obsidion/front-core"

const state = vi.hoisted(() => ({
  contacts: [] as ContactRow[],
  contactsHydrated: true,
  contactsFailed: false,
  requests: [] as PaymentRequest[],
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useConfigValue: () => ({ value: true, setValue: vi.fn() }),
  useContactsDirectory: () => ({
    contacts: state.contacts,
    hydrated: state.contactsHydrated,
    failed: state.contactsFailed,
  }),
  RequestStorage: {
    get: () => ({ list: async () => state.requests, subscribe: () => () => {} }),
  },
}))
const rows = await (async () => {
  const { memoryStore } = await import("@obsidion/front-core")
  return memoryStore<readonly Transaction[]>([])
})()
vi.mock("../src/platform/storage/activity", async () => {
  const { useStore } = await import("@obsidion/front-core")
  return { useActivityRows: () => useStore(rows.readonly) }
})

const { useNonContactRequests } = await import("../src/features/requests/useNonContactRequests")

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
  const { requests, unavailable } = useNonContactRequests()
  return (
    <>
      <output>{requests.map((r) => r.id).join(",")}</output>
      <data>{String(unavailable)}</data>
    </>
  )
}

let container: HTMLDivElement
let root: Root
const render = () => act(async () => root.render(<Probe />))
const listed = () => container.querySelector("output")!.textContent
const unavailable = () => container.querySelector("data")!.textContent
const setRows = (next: Transaction[]) => act(async () => rows.set(next))

beforeEach(() => {
  state.contacts = [mina]
  state.contactsHydrated = true
  state.contactsFailed = false
  state.requests = [request]
  rows.set([])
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
    rows.set([sendFor(status)])
    await render()
    expect(listed()).toBe("")

    state.contacts = []
    await render()
    expect(listed()).toBe("")

    await setRows([sendFor("failed")])
    expect(listed()).toBe(request.id)
  },
)

it("reports unavailable while the contacts cannot be read", async () => {
  state.contacts = []
  state.contactsHydrated = false
  state.contactsFailed = true
  await render()
  expect([listed(), unavailable()]).toEqual(["", "true"])
})

it("lists nothing and reports unavailable when a contacts read fails after one succeeded, until a read lands", async () => {
  state.contacts = []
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
  state.requests = [{ ...request, expiresAt: Date.now() + 1_000 }]
  await render()
  expect(listed()).toBe(request.id)

  await act(() => vi.advanceTimersByTimeAsync(1_001))
  expect(listed()).toBe("")
})
