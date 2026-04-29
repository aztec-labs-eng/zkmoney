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

async function loadTracker() {
  const { DepositTrackingService } = await import(
    "../../../src/backend/deposits/DepositTrackingService"
  )
  return DepositTrackingService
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
    vi.stubGlobal("fetch", vi.fn())
  })

  afterEach(() => {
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
})
