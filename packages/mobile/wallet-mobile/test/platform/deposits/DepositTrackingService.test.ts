import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hash } from "viem"

import type { DepositRecord } from "../../../src/backend/deposits/DepositStore"

const { mockUpsertDepositL1WalletContact } = vi.hoisted(() => ({
  mockUpsertDepositL1WalletContact: vi.fn(),
}))

vi.mock("../../../src/backend/bridge/l1WalletContacts", () => ({
  upsertDepositL1WalletContact: mockUpsertDepositL1WalletContact,
}))

vi.mock("../../../src/config", () => ({
  ENS_GATEWAY_URL: "https://gateway.example",
}))

vi.mock("../../../src/wallet/config", () => ({
  TOKEN_DECIMALS: 6,
}))

vi.mock("viem", () => ({
  formatUnits: vi.fn((value: bigint) => value.toString()),
}))

const DEPOSIT_ADDRESS = "0xDe00000000000000000000000000000000000001" as Address
const FUNDER_ADDRESS = "0xF000000000000000000000000000000000000001" as Address
const FUNDING_TX_HASH =
  "0x0000000000000000000000000000000000000000000000000000000000000001" as Hash

function makeRecord(overrides: Partial<DepositRecord> = {}): DepositRecord {
  return {
    depositAddress: DEPOSIT_ADDRESS,
    l1TxHash: FUNDING_TX_HASH,
    l1ChainId: 1,
    amount: "25",
    tokenSymbol: "USDC",
    walletAddress: FUNDER_ADDRESS,
    phase: "detecting",
    startTime: Date.now(),
    walletName: "Rainbow",
    walletImageUrl: "https://example.com/rainbow.png",
    walletProvider: "rainbow",
    ...overrides,
  }
}

function makeStore(initialRecord: DepositRecord) {
  let record = initialRecord

  return {
    get: vi.fn(() => record),
    upsert: vi.fn(async (depositAddress: Address, patch: Partial<DepositRecord>) => {
      record = { ...record, ...patch, depositAddress }
      if ((record.phase === "done" || record.phase === "failed") && !record.endTime) {
        record.endTime = 2000
      }
      return record
    }),
  }
}

function mockAbortableFetch(error = new Error("aborted")) {
  vi.mocked(fetch).mockImplementation(((_url: string, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal
      if (signal?.aborted) {
        reject(error)
        return
      }
      signal?.addEventListener("abort", () => reject(error), { once: true })
    })
  }) as typeof fetch)
}

async function loadTracker() {
  const { DepositTrackingService } = await import(
    "../../../src/backend/deposits/DepositTrackingService"
  )
  return DepositTrackingService
}

async function makeTickHarness(initialRecord: DepositRecord = makeRecord()) {
  const DepositTrackingService = await loadTracker()
  const store = makeStore(initialRecord)
  const tracker = DepositTrackingService.get(store as never, "https://gateway.example") as unknown as {
    tick(depositAddress: Address): Promise<void>
  }
  return { store, tracker }
}

async function tickWithStatus(initialRecord: DepositRecord, status: Record<string, unknown>) {
  const DepositTrackingService = await loadTracker()
  const store = makeStore(initialRecord)
  vi.mocked(fetch).mockResolvedValue({
    ok: true,
    json: async () => ({
      depositAddress: DEPOSIT_ADDRESS,
      ...status,
    }),
  } as Response)

  const tracker = DepositTrackingService.get(store as never, "https://gateway.example") as unknown as {
    tick(depositAddress: Address): Promise<void>
  }

  await tracker.tick(DEPOSIT_ADDRESS)

  return store
}

describe("DepositTrackingService contact upsert", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.useRealTimers()
    vi.stubGlobal("fetch", vi.fn())
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("saves the funding wallet as a deposit-attested contact once funds are detected", async () => {
    const startTime = Date.now()

    await tickWithStatus(makeRecord({ startTime }), {
      phase: "detecting",
      fundingTxHash: FUNDING_TX_HASH,
      fundingFromAddress: FUNDER_ADDRESS,
    })

    expect(mockUpsertDepositL1WalletContact).toHaveBeenCalledWith({
      address: FUNDER_ADDRESS,
      walletName: "Rainbow",
      walletImageUrl: "https://example.com/rainbow.png",
      walletProvider: "rainbow",
      lastUsedAt: startTime,
    })
  })

  it("saves the funding wallet while a manual deposit is still sweeping", async () => {
    await tickWithStatus(makeRecord(), {
      phase: "sweeping",
      fundingTxHash: FUNDING_TX_HASH,
      fundingFromAddress: FUNDER_ADDRESS,
    })

    expect(mockUpsertDepositL1WalletContact).toHaveBeenCalledWith(
      expect.objectContaining({
        address: FUNDER_ADDRESS,
        walletProvider: "rainbow",
      }),
    )
  })

  it("uses a previously observed funding wallet when the final success response omits it", async () => {
    await tickWithStatus(makeRecord({ fundingFromAddress: FUNDER_ADDRESS }), {
      phase: "done",
      fundingTxHash: FUNDING_TX_HASH,
    })

    expect(mockUpsertDepositL1WalletContact).toHaveBeenCalledWith(
      expect.objectContaining({
        address: FUNDER_ADDRESS,
        lastUsedAt: 2000,
      }),
    )
  })

  it("does not save a contact for failed deposits", async () => {
    await tickWithStatus(makeRecord(), {
      phase: "failed",
      fundingTxHash: FUNDING_TX_HASH,
      fundingFromAddress: FUNDER_ADDRESS,
    })

    expect(mockUpsertDepositL1WalletContact).not.toHaveBeenCalled()
  })

  it("marks a deposit stalled when a gateway poll times out", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"))
    mockAbortableFetch()
    const { store, tracker } = await makeTickHarness(makeRecord({ startTime: Date.now() }))

    const tick = tracker.tick(DEPOSIT_ADDRESS)
    await vi.advanceTimersByTimeAsync(8_000)
    await tick

    expect(store.upsert).toHaveBeenCalledWith(DEPOSIT_ADDRESS, {
      phase: "stalled",
      error: "aborted",
    })
  })

  it("skips overlapping deposit polls while a fetch is still in flight", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"))
    mockAbortableFetch()
    const { tracker } = await makeTickHarness(makeRecord({ startTime: Date.now() }))

    const firstTick = tracker.tick(DEPOSIT_ADDRESS)
    await tracker.tick(DEPOSIT_ADDRESS)

    expect(fetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(8_000)
    await firstTick
  })

  it("backs off repeated transient gateway failures and resets after a 404", async () => {
    vi.useFakeTimers()
    const start = new Date("2026-01-01T00:00:00.000Z").getTime()
    vi.setSystemTime(start)
    const { store, tracker } = await makeTickHarness(makeRecord({ startTime: Date.now() }))
    vi.mocked(fetch)
      .mockResolvedValueOnce({ ok: false, status: 500 } as Response)
      .mockResolvedValueOnce({ ok: false, status: 404 } as Response)
      .mockResolvedValueOnce({ ok: false, status: 500 } as Response)

    await tracker.tick(DEPOSIT_ADDRESS)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(store.upsert).toHaveBeenCalledTimes(1)

    await tracker.tick(DEPOSIT_ADDRESS)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(store.upsert).toHaveBeenCalledTimes(1)

    vi.setSystemTime(start + 8_000)
    await tracker.tick(DEPOSIT_ADDRESS)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(store.upsert).toHaveBeenCalledTimes(1)

    await tracker.tick(DEPOSIT_ADDRESS)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(store.upsert).toHaveBeenCalledTimes(2)
  })
})
