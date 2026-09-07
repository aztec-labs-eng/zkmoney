/**
 * The session probe's pending-paylink lane: reconcile runs on chain time before the manifest is
 * consulted (so reminders outlive a delisted deployment), an unreadable tip skips it instead of
 * judging by the wall clock, and the probe's locked rows reach the store.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  reconcile: vi.fn(),
  recordPending: vi.fn(),
  latestChainSeconds: vi.fn(),
  probe: vi.fn(),
  detect: vi.fn(),
  derive: vi.fn(),
  setupSipaDiscovery: vi.fn(),
  fetchSipaNotes: vi.fn(),
  serviceDeps: [] as unknown[],
}))

vi.mock("@obsidion/front-core", () => ({
  PendingPaylinkMigrationService: class {
    reconcile = h.reconcile
    recordPending = h.recordPending
    constructor(deps: unknown) {
      h.serviceDeps.push(deps)
    }
  },
  PendingPaylinkMigrationStore: { get: () => ({}) },
  AppNotificationStore: { get: () => ({}) },
  TransactionStorage: { get: () => ({ getTransactions: async () => [] }) },
  WithdrawalStorage: { get: () => ({ load: async () => {}, list: () => [] }) },
  deriveStealthKey: () => ({ publicKey: "pk" }),
  deriveRefundableSipaSources: h.derive,
  setupSipaDiscovery: h.setupSipaDiscovery,
}))
vi.mock("@obsidion/sdk", () => ({
  IntraRollupMigrationService: { detectHistoricDeployments: h.detect },
  getSipaBroadcasterArtifact: async () => ({}),
  fetchSipaNotes: h.fetchSipaNotes,
  isSipaDepositClaimed: vi.fn(),
  SIPABroadcasterContract: { at: vi.fn() },
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ oxideProfile: {}, network: "sandbox", l1ChainId: 1 }),
}))
vi.mock("../src/config/oxideTuple", () => ({
  l1PublicClient: () => ({ getBlockNumber: async () => 1n, readContract: vi.fn() }),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => "0x01" }),
}))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/features/paylink/chainTime", () => ({ latestChainSeconds: h.latestChainSeconds }))
vi.mock("../src/features/migration/historicResiduals", () => ({
  probeHistoricResiduals: h.probe,
  countPendingWithdrawals: () => 0,
}))

const { probeAccountResiduals, reconcilePendingPaylinks } = await import(
  "../src/features/migration/probeAccountResiduals"
)

const wallet = { node: {}, pxe: {} } as never
const account = {
  getAddress: () => ({ toString: () => "0xacct" }),
  makeDepositSpendMetadataResolver: async () => async () => ({ masterNullifierHidingKey: 1 }),
} as never
const tuple = { portal: "0xhistoric", l2Token: "0xtok" }
const current = { portal: "0xcurrent", l2Token: "0xtok2", timestamp: "2026-08-14T10:00:00.000Z" }
const lockedRow = { txHash: "0xRow", untilClaimable: 1_800_000_000 }
const lockedSummary = {
  tuple,
  balance: 0n,
  sweptDeposits: 0,
  inTransitDeposits: 0,
  paylinkEscrows: 0,
  lockedPaylinks: [lockedRow],
  paylinkCandidates: [lockedRow],
  hasResiduals: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  h.reconcile.mockResolvedValue([])
  h.recordPending.mockResolvedValue(undefined)
  h.setupSipaDiscovery.mockResolvedValue({ broadcaster: "0xbroadcaster" })
  h.fetchSipaNotes.mockResolvedValue([])
  h.derive.mockResolvedValue([])
})

describe("probeAccountResiduals — pending paylinks", () => {
  it("reconciles on chain time before the manifest is read, even with no retired deployments", async () => {
    h.latestChainSeconds.mockResolvedValue(1234)
    h.detect.mockResolvedValue({ current, historic: [] })
    await expect(probeAccountResiduals(wallet, account)).resolves.toBeNull()
    expect(h.reconcile).toHaveBeenCalledWith(1234)
    expect(h.reconcile.mock.invocationCallOrder[0]).toBeLessThan(
      h.detect.mock.invocationCallOrder[0]!,
    )
    expect(h.probe).not.toHaveBeenCalled()
    expect(h.recordPending).not.toHaveBeenCalled()
  })

  it("skips reconcile when the tip is unreadable and lets the probe use its own default clock", async () => {
    h.latestChainSeconds.mockRejectedValue(new Error("node down"))
    h.detect.mockResolvedValue({ current, historic: [tuple] })
    h.probe.mockResolvedValue([lockedSummary])
    const result = await probeAccountResiduals(wallet, account)
    expect(h.reconcile).not.toHaveBeenCalled()
    expect(h.probe.mock.calls[0]![0].nowSec).toBeNull()
    expect(result?.residuals).toEqual([lockedSummary])
  })

  it("hands chain time to the probe, records its locked rows, and passes the spent check through", async () => {
    h.latestChainSeconds.mockResolvedValue(1_700_000_000)
    h.detect.mockResolvedValue({ current, historic: [tuple] })
    h.probe.mockResolvedValue([lockedSummary])
    const checkSpent = vi.fn()
    await probeAccountResiduals(wallet, account, checkSpent)
    expect(h.probe.mock.calls[0]![0].nowSec).toBe(1_700_000_000)
    expect(h.recordPending).toHaveBeenCalledWith([lockedRow])
    // Once before the manifest (delisted deployments), once after recording (links found expired).
    expect(h.reconcile).toHaveBeenCalledTimes(2)
    expect(h.serviceDeps.at(-1)).toMatchObject({ checkSpent })
  })

  it("reconcilePendingPaylinks runs the reconcile lane alone, with the spent check, and no probe", async () => {
    h.latestChainSeconds.mockResolvedValue(42)
    const checkSpent = vi.fn()
    await reconcilePendingPaylinks(wallet, checkSpent)
    expect(h.reconcile).toHaveBeenCalledWith(42)
    expect(h.serviceDeps.at(-1)).toMatchObject({ checkSpent })
    expect(h.detect).not.toHaveBeenCalled()
    expect(h.probe).not.toHaveBeenCalled()
  })
})

describe("probeAccountResiduals — historic SIPA derivation", () => {
  it("derives each retired deployment from its own tuple, never from a chain pointer", async () => {
    h.latestChainSeconds.mockResolvedValue(1_700_000_000)
    h.detect.mockResolvedValue({ current, historic: [tuple] })
    h.probe.mockResolvedValue([lockedSummary])
    await probeAccountResiduals(wallet, account)

    // The probe hands the discovery seam a per-tuple `sources`; run it as the residual scan would.
    await h.probe.mock.calls[0]![0].sipaDiscovery.sources(tuple)

    const args = h.derive.mock.calls[0]![0]
    expect(args.tuple).toBe(tuple)
    // The tuple names the generation. The derivation must have no way to reach past it for a live
    // factory read, which could answer for a different pool than these notes were selected under.
    expect(args).not.toHaveProperty("readSipaImplementation")
  })
})
