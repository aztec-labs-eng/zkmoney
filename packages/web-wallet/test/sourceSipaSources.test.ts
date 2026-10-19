import { describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  sender: "0x" + "12".repeat(32),
  deriveSources: vi.fn(() => []),
}))

vi.mock("@obsidion/front-core", () => ({
  createRefundDepositL1Reads: vi.fn(),
  deploymentScanRange: vi.fn(),
  deriveBootstrapKey: vi.fn(),
  deriveRefundableSipaSources: h.deriveSources,
  deriveStealthKey: () => ({ publicKey: { x: 3n, y: 4n } }),
  scanSweptDeposits: vi.fn(),
  setupSipaDiscovery: vi.fn(),
}))
vi.mock("@obsidion/sdk", () => ({ fetchSipaEvents: vi.fn(), predictAccountAddress: vi.fn() }))
vi.mock("../src/config/classArtifacts", () => ({ getWebBroadcasterArtifact: vi.fn() }))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({
    sourceRollups: [{ pins: [{ portal: "0xABC", resolverL2Address: h.sender }] }],
  }),
}))

const { sourceSipaSources } = await import("../src/features/migration/sourceSipaSources")

describe("sourceSipaSources", () => {
  it("passes the matching retired portal's sender to the source generation", async () => {
    const sipaSources = vi.fn(async () => [])
    const tuple = { portal: "0xabc" } as never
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
      current,
      resolverL2Address: h.sender,
      scanHead: "42",
      stealthPublicKey: { x: "3", y: "4" },
      recoveryAccount: undefined,
    })
    expect(h.deriveSources).not.toHaveBeenCalled()
  })
})
