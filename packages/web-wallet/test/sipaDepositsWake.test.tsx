/** A resolver payment recorded while a sync pass runs gets a pass of its own once that one ends. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  passes: [] as ((result: unknown) => void)[],
  onFunded: undefined as (() => void) | undefined,
}))

vi.mock("@obsidion/front-core", () => ({
  SIPADepositStore: { get: () => ({}) },
  RequestStorage: { get: () => ({}) },
  bootPriority: {
    whenReady: async () => undefined,
    depositProgress: () => undefined,
    depositsReplayed: () => undefined,
  },
  reconcileSipaRequestFulfillments: async () => undefined,
  useAztecContext: () => ({ obsidionWallet: {} }),
  useAssetContext: () => ({ tokenService: {} }),
  useCachedRecords: () => ({ records: [] }),
}))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/platform/visibilityScheduler", () => ({ whenVisibilityChanges: () => () => {} }))
vi.mock("../src/lib/analytics", () => ({ fireEvent: () => undefined }))
const gateway = {
  warm: async () => undefined,
  sync: vi.fn(() => new Promise((resolve) => h.passes.push(resolve))),
  resolverPayments: (onFunded: () => void) => {
    h.onFunded = onFunded
    return { tick: async () => 12_000 }
  },
}
vi.mock("../src/features/deposit/sipaGateway", () => ({ getSipaDepositGateway: () => gateway }))

const { useSipaDeposits } = await import("../src/features/deposit/useSipaDeposits")

const IDLE = { active: 0, failed: 0 }

function Probe() {
  useSipaDeposits()
  return null
}

describe("useSipaDeposits wake", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    container = document.createElement("div")
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    vi.useRealTimers()
  })

  it("runs another pass at once when a payment lands mid-pass", async () => {
    await act(async () => root.render(<Probe />))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(gateway.sync).toHaveBeenCalledTimes(1)

    h.onFunded!()
    await act(async () => h.passes[0]!(IDLE))
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(gateway.sync).toHaveBeenCalledTimes(2)
  })
})
