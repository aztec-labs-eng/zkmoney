/** The background poll: it records each pot's view with every member's computed share, leaves a
 *  settled pot be, and sends nothing, even for a closed pot that still owes payouts. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  pots: [] as { potAddress: string; fragment: string }[],
  seen: new Map<string, unknown>(),
  status: new Map<string, Record<string, unknown>>(),
  reads: vi.fn(),
  executed: vi.fn(async (_deps: unknown, _fragment: string, hashes: string[]) => new Set(hashes)),
  send: vi.fn(async () => [] as string[]),
}))

vi.mock("../../../../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../../../../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../../../../src/platform/storage/accountLocalStorage", () => ({ accountLocalStorage: {} }))
vi.mock("../../../../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => ({}) }))
vi.mock("../../../../src/features/paylink/potRoster", () => ({ knownPotContexts: async () => h.pots }))
vi.mock("../../../../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({
    records: () => [
      {
        intent: "pot",
        potFragment: "owed",
        potMember: 0,
        phase: "claimed",
        netAmount: "7",
        amount: "0",
      },
    ],
  }),
}))
vi.mock("../../../../src/features/paylink/potSavingsSync", () => ({
  claimPotPaid: async () => undefined,
  potSaves: () => false,
  potPendingArrivals: () => [],
  requestPotSavingsPass: vi.fn(),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  PotSignatureStore: {
    get: () => ({ list: async () => [{ proposalHash: "0xPAID" }] }),
  },
  PotStatusStore: {
    get: () => ({
      get: async (pot: string) => h.seen.get(pot) ?? null,
      put: async (pot: string, snap: unknown) => void h.seen.set(pot, snap),
    }),
  },
}))
vi.mock("../../../../src/features/paylink/splitLink", () => ({
  decodeSplitFragment: () => ({}),
  splitLinkStatus: async (_deps: unknown, fragment: string) => {
    h.reads(fragment)
    return { params: {}, status: h.status.get(fragment) }
  },
  syncPotJoin: async () => undefined,
  executedPotProposals: h.executed,
  sendPotPayouts: h.send,
  refundEveryone: h.send,
  runPotProposal: h.send,
}))

const { PotStatusMount, POT_STATUS_POLL_MS } = await import(
  "../../../../src/features/paylink/PotStatusMount"
)

const status = (over: Record<string, unknown>) => ({
  memberCount: 2,
  ended: "closed",
  settled: true,
  expiresAt: 0n,
  slots: [0n, 5n],
  potTotal: 5n,
  held: 12n,
  contributions: [],
  pendingPayouts: [],
  ...over,
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement("div")
  root = createRoot(container)
  h.pots = [
    { potAddress: "0xowed", fragment: "owed" },
    { potAddress: "0xdone", fragment: "done" },
  ]
  h.seen = new Map([["0xdone", { settled: true, pendingPayouts: [] }]])
  h.status = new Map([
    ["owed", status({ pendingPayouts: [{ memberIndex: 1, amount: 5n }] })],
    ["done", status({})],
  ])
  h.reads.mockClear()
  h.executed.mockClear()
  h.send.mockClear()
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

describe("PotStatusMount", () => {
  it("records a closed pot's view on every poll, skips a settled one, and never sends", async () => {
    await act(async () => root.render(<PotStatusMount />))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    await act(async () => vi.advanceTimersByTimeAsync(POT_STATUS_POLL_MS))
    expect(h.reads.mock.calls).toEqual([["owed"], ["owed"]])
    expect(h.send).not.toHaveBeenCalled()
  })

  it("records each member's share with adds no slot holds yet", async () => {
    h.status.set("owed", status({ ended: null, settled: false, slots: [3n, 5n] }))
    await act(async () => root.render(<PotStatusMount />))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    // Member 0's deposit by address is in no slot, and still counts as theirs.
    expect((h.seen.get("0xowed") as { added?: string[] }).added).toEqual(["10", "5"])
  })

  it("records which known proposals have run, and reads them again only after the pot ran one", async () => {
    h.pots = [{ potAddress: "0xowed", fragment: "owed" }]
    h.status.set("owed", status({ ended: null, settled: false, approvedActions: 1 }))
    await act(async () => root.render(<PotStatusMount />))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect((h.seen.get("0xowed") as { ran?: string[] }).ran).toEqual(["0xpaid"])
    await act(async () => vi.advanceTimersByTimeAsync(POT_STATUS_POLL_MS))
    expect(h.executed).toHaveBeenCalledTimes(1)
    h.status.set("owed", status({ ended: null, settled: false, approvedActions: 2 }))
    await act(async () => vi.advanceTimersByTimeAsync(POT_STATUS_POLL_MS))
    expect(h.executed).toHaveBeenCalledTimes(2)
  })
})
