/**
 * sourceFrozenEscrows — which of this browser's link rows become discovery hints for a frozen source:
 * the rows the residual probe attributes to it, in this rollup's database and earlier ones, and only
 * links on the source's chain and rollup.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"

const h = vi.hoisted(() => ({
  discover: vi.fn(),
  rows: [] as unknown[],
  otherRows: [] as unknown[],
}))

vi.mock("@obsidion/sdk", () => ({
  ContractService: { getInstance: () => ({}) },
  createTransferEventSource: () => ({}),
  discoverFrozenEscrows: h.discover,
  PaylinkService: class {},
  TokenService: { create: async () => ({}) },
}))
vi.mock("@obsidion/front-core", () => ({
  TRANSACTIONS_STORAGE_KEY: "obsidion_transactions",
  TransactionStorage: { get: () => ({ getTransactions: async () => h.rows }) },
  creatorLinksFromRows: async (rows: Array<{ link: unknown }>) => rows.map((row) => row.link),
}))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({
  webStorage: { getItemFromOtherDatabases: async () => [JSON.stringify(h.otherRows)] },
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ l1ChainId: 31337 }) }))

const { sourceFrozenEscrows } = await import("../src/features/migration/sourceFrozenEscrows")

const SOURCE_TOKEN = "0x" + "01".repeat(32)
const tuple = { l2Token: SOURCE_TOKEN, rollupVersion: "7" } as OxideEnvTuple
const current = { timestamp: "2026-08-14T10:00:00.000Z" } as OxideEnvTuple
const before = Date.parse("2026-08-01T00:00:00Z")
const link = (name: string, rollupVersion = 7, chainId = 31337) => ({
  name,
  rollupVersion,
  chainId,
})
const row = (name: string, over: Record<string, unknown> = {}) => ({
  emailPaymentAction: "Pay To Email",
  timestamp: before,
  link: link(name),
  ...over,
})

describe("sourceFrozenEscrows", () => {
  beforeEach(() => {
    h.discover.mockReset()
    h.discover.mockResolvedValue([])
  })

  it("hints the source's links, legacy rows included, from every database", async () => {
    h.rows = [
      row("tokened", { tokenAddress: SOURCE_TOKEN.toUpperCase().replace("0X", "0x") }),
      row("legacy"),
      row("after the cutover", { timestamp: Date.parse("2026-08-15T00:00:00Z") }),
      row("another token", { tokenAddress: "0x" + "02".repeat(32) }),
      row("another rollup", { link: link("another rollup", 9) }),
      row("another chain", { link: link("another chain", 7, 1) }),
    ]
    h.otherRows = [row("earlier rollup", { tokenAddress: SOURCE_TOKEN })]
    await sourceFrozenEscrows({
      chain: { wallet: {} as never, account: { getAddress: () => "0xacc" } as never },
      tuple,
      current,
      masterSecret: {} as never,
    })
    expect(h.discover.mock.calls[0]![0].hints.map((l: { name: string }) => l.name)).toEqual([
      "tokened",
      "legacy",
      "earlier rollup",
    ])
  })
})
