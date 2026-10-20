import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  sender: "0x" + "12".repeat(32),
  deriveSources: vi.fn(() => []),
  history: vi.fn(),
  override: undefined as string | undefined,
  range: vi.fn(async () => ({ fromBlock: 1n, toBlock: 42n })),
}))

vi.mock("@obsidion/front-core", () => ({
  createRefundDepositL1Reads: vi.fn(),
  deploymentScanRange: h.range,
  deriveBootstrapKey: vi.fn(),
  deriveRefundableSipaSources: h.deriveSources,
  deriveStealthKey: () => ({ publicKey: { x: 3n, y: 4n } }),
  scanSweptDeposits: vi.fn(),
  setupSipaDiscovery: vi.fn(),
}))
vi.mock("@obsidion/sdk", () => ({
  fetchSipaEvents: vi.fn(),
  predictAccountAddress: vi.fn(),
  fetchHistoricalSipaResolverOperators: h.history,
  resolverSelectionPolicy: () => ({ failOnAmbiguousMatch: true }),
}))
vi.mock("../src/config/classArtifacts", () => ({ getWebBroadcasterArtifact: vi.fn() }))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({
    sourceRollups: [{ pins: [{ portal: "0xABC", resolverL2Address: h.override }] }],
  }),
}))

const { sourceSipaSources } = await import("../src/features/migration/sourceSipaSources")

beforeEach(() => {
  h.override = undefined
  h.history.mockReset().mockResolvedValue([{ l2Address: h.sender }, { l2Address: "rotated" }])
})

describe("sourceSipaSources", () => {
  it("passes the matching retired portal's sender to the source generation", async () => {
    const sipaSources = vi.fn(async () => [])
    h.override = h.sender
    const tuple = {
      portal: "0xabc",
      accountMetadataRegistry: "registry",
      forwardingTable: "table",
    } as never
    const current = { portal: "0xcurrent" } as never
    await sourceSipaSources({
      chain: { kind: "generation", session: { address: "account", sipaSources } as never },
      tuple,
      current,
      publicClient: {} as never,
      masterSecret: {} as never,
      scanHead: 42n,
    })
    expect(sipaSources).toHaveBeenCalledWith({
      tuple,
      resolverL2Addresses: [h.sender],
      stealthPublicKey: { x: "3", y: "4" },
      recoveryAccount: undefined,
    })
    expect(h.deriveSources).not.toHaveBeenCalled()
  })
  it("passes historical senders to the v5 bundle without a profile override", async () => {
    const sipaSources = vi.fn(async () => [])
    const tuple = {
      portal: "0xabc",
      accountMetadataRegistry: "registry",
      forwardingTable: "table",
    } as never
    const publicClient = {} as never
    await sourceSipaSources({
      chain: { kind: "generation", session: { address: "account", sipaSources } as never },
      tuple,
      current: {} as never,
      publicClient,
      masterSecret: {} as never,
      scanHead: 42n,
    })
    expect(sipaSources).toHaveBeenCalledWith(
      expect.objectContaining({ resolverL2Addresses: [h.sender, "rotated"] }),
    )
    expect(h.history).toHaveBeenCalledWith(
      publicClient,
      "registry",
      { fromBlock: 1n, toBlock: 42n },
      expect.objectContaining({ forwardingTable: "table" }),
    )
  })

  it("stops before opening discovery when the historical scan fails", async () => {
    h.history.mockRejectedValue(new Error("history unavailable"))
    const sipaSources = vi.fn()
    await expect(
      sourceSipaSources({
        chain: { kind: "generation", session: { address: "account", sipaSources } as never },
        tuple: {
          portal: "0xabc",
          accountMetadataRegistry: "registry",
          forwardingTable: "table",
        } as never,
        current: {} as never,
        publicClient: {} as never,
        masterSecret: {} as never,
        scanHead: 42n,
      }),
    ).rejects.toThrow("history unavailable")
    expect(sipaSources).not.toHaveBeenCalled()
  })
})
