/** The inbox hook leaves out requests a send already answered, like Activity does. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { ContactRow, PaymentRequest, Transaction } from "@obsidion/front-core"

const state = vi.hoisted(() => ({
  contacts: [] as ContactRow[],
  requests: [] as PaymentRequest[],
  transactions: (async () => []) as () => Promise<Transaction[]>,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useConfigValue: () => ({ value: true, setValue: vi.fn() }),
  useContactsDirectory: () => ({ contacts: state.contacts, hydrated: true }),
  RequestStorage: {
    get: () => ({ list: async () => state.requests, subscribe: () => () => {} }),
  },
  TransactionStorage: { get: () => ({ getTransactions: () => state.transactions() }) },
}))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))

const { globalEventEmitter } = await import("@obsidion/front-core")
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
  const { requests } = useNonContactRequests()
  return <output>{requests.map((r) => r.id).join(",")}</output>
}

let container: HTMLDivElement
let root: Root
const render = () => act(async () => root.render(<Probe />))
const listed = () => container.querySelector("output")!.textContent

beforeEach(() => {
  state.contacts = [mina]
  state.requests = [request]
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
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
    await act(async () => globalEventEmitter.emitTransactionsUpdated())
    expect(listed()).toBe(request.id)
  },
)

it("lists nothing before the transactions load", async () => {
  state.contacts = []
  state.transactions = () => new Promise(() => {})
  await render()
  expect(listed()).toBe("")
})
