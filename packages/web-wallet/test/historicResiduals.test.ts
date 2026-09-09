/**
 * probeHistoricResiduals — attribution + per-probe isolation, with the sdk/front-core seams
 * stubbed. The real probes are covered by the funded Playwright spec; this pins the composition:
 * paylink rows attribute by tokenAddress (timestamp fallback), and one failing probe never hides
 * the others.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"

// The sdk touches: PXE-first binding of the retired token, the wrapper binding and the balance
// adapter. Stubbed per test; `createMock` is the adapter's balanceOf.
const { createMock, registerMock, atMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  registerMock: vi.fn(),
  atMock: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  registerVendoredInstance: registerMock,
  OxideTokenContract: { at: atMock },
  oxideTokenAdapter: () => ({ balanceOf: createMock }),
}))

// front-core's dist (this worktree's built copy) predates BroadcasterClassMismatchError; add it
// via the mock so historicResiduals.ts's instanceof check has something real to match against.
const { MockBroadcasterClassMismatchError } = vi.hoisted(() => ({
  MockBroadcasterClassMismatchError: class extends Error {},
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  BroadcasterClassMismatchError: MockBroadcasterClassMismatchError,
}))

import {
  countPendingWithdrawals,
  probeHistoricResiduals,
} from "../src/features/migration/historicResiduals"

const HISTORIC_L2_TOKEN = "0x" + "01".repeat(32)
const CURRENT_TS = "2026-08-14T10:00:00.000Z"

const tuple = (over: Partial<OxideEnvTuple> = {}): OxideEnvTuple =>
  ({
    version: "v5",
    gitSha: "",
    timestamp: "2026-08-14T09:00:00.000Z",
    portal: "0x" + "aa".repeat(20),
    token: "0x" + "cc".repeat(20),
    l2Token: HISTORIC_L2_TOKEN,
    enclaveUrl: "http://tee.example.test/rpc",
    pcr0: "",
    rollupVersion: "7",
    ...over,
  } as OxideEnvTuple)

const account = {
  getAddress: () => ({ toString: () => "0x" + "ee".repeat(32) }),
}

const supported = (family: string, classId: string) => ({
  supported: true as const,
  family,
  classId,
  interfaceId: `${family}-v1`,
  loadArtifact: async () => ({ name: family }),
})
const SUPPORTED_VERSIONS = {
  token: supported("oxideToken", "0x" + "2a".repeat(32)),
  broadcaster: supported("sipaBroadcaster", "0x" + "1b".repeat(32)),
}
const unsupported = (reason: string) => ({
  supported: false as const,
  family: "oxideToken",
  reason,
})

beforeEach(() => {
  createMock.mockReset()
  registerMock.mockReset().mockResolvedValue({ ok: true, instance: {} })
  atMock.mockReset().mockImplementation((address: { toString(): string }) => ({ address }))
})

const payRow = (over: Record<string, unknown>) => ({
  emailPaymentAction: "Pay To Email",
  status: "success",
  paylink: "https://link",
  taggingSecret: "0x1",
  fromClaimable: 0,
  untilClaimable: 1, // window long past → refund-eligible
  timestamp: Date.parse("2026-08-01T00:00:00Z"),
  ...over,
})

function deps(over: Record<string, unknown> = {}) {
  return {
    wallet: {} as never,
    account: account as never,
    publicClient: {} as never,
    current: tuple({ timestamp: CURRENT_TS, l2Token: "0x" + "02".repeat(32) }),
    historic: [tuple()],
    rows: [],
    nowSec: Math.floor(Date.parse("2026-08-15T00:00:00Z") / 1000),
    versions: async () => SUPPORTED_VERSIONS,
    ...over,
  } as never
}

describe("probeHistoricResiduals", () => {
  it("reports a balance residual read through the adapter on the PXE-first-bound historic token", async () => {
    createMock.mockResolvedValueOnce(5n)
    const [summary] = await probeHistoricResiduals(deps())
    expect(summary!.balance).toBe(5n)
    expect(summary!).toMatchObject({ hasResiduals: true, unsupported: false })
    // The declared (vendored) token version is what gets registered and bound.
    expect(registerMock.mock.calls[0]![1].toString()).toBe(HISTORIC_L2_TOKEN)
    expect(registerMock.mock.calls[0]![2]).toBe(SUPPORTED_VERSIONS.token)
    expect(atMock.mock.calls[0]![0].toString()).toBe(HISTORIC_L2_TOKEN)
    expect(atMock.mock.calls[0]![1]).toEqual({ name: "oxideToken" })
    expect(createMock.mock.calls[0]![1].toString()).toBe(account.getAddress().toString())
  })

  it("an undeclared deployment is unsupported, not a residual, and touches nothing", async () => {
    const [summary] = await probeHistoricResiduals(
      deps({
        versions: async () => ({
          token: unsupported("no-declaration"),
          broadcaster: SUPPORTED_VERSIONS.broadcaster,
        }),
        rows: [payRow({ tokenAddress: HISTORIC_L2_TOKEN })],
        sipaDiscovery: { sources: vi.fn(), scanRange: vi.fn(), balance: vi.fn(), claimed: vi.fn() },
      }),
    )
    expect(summary).toMatchObject({
      unsupported: true,
      unsupportedReason: "no-declaration",
      hasResiduals: false,
      incomplete: false,
      paylinkCandidates: [],
    })
    expect(registerMock).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
  })

  it("an unknown broadcaster interface is unsupported with that reason", async () => {
    const [summary] = await probeHistoricResiduals(
      deps({
        versions: async () => ({
          token: SUPPORTED_VERSIONS.token,
          broadcaster: { ...unsupported("unknown-interface"), family: "sipaBroadcaster" },
        }),
      }),
    )
    expect(summary).toMatchObject({ unsupported: true, unsupportedReason: "unknown-interface" })
    expect(registerMock).not.toHaveBeenCalled()
  })

  it("is unsupported when the chain runs another class than the declaration", async () => {
    registerMock.mockResolvedValue({ ok: false, reason: "class-mismatch", onChainClassId: "0x1" })
    const [summary] = await probeHistoricResiduals(
      deps({ rows: [payRow({ tokenAddress: HISTORIC_L2_TOKEN })] }),
    )
    expect(summary).toMatchObject({
      unsupported: true,
      unsupportedReason: "class-mismatch",
      hasResiduals: false,
    })
    expect(createMock).not.toHaveBeenCalled()
  })

  it("is unsupported, not incomplete, when SIPA discovery rejects with a broadcaster class mismatch", async () => {
    createMock.mockResolvedValue(0n)
    const [summary] = await probeHistoricResiduals(
      deps({
        sipaDiscovery: {
          sources: vi.fn(async () => {
            throw new MockBroadcasterClassMismatchError("mismatch")
          }),
          scanRange: vi.fn(),
          balance: vi.fn(),
          claimed: vi.fn(),
        },
      }),
    )
    expect(summary).toMatchObject({
      unsupported: true,
      unsupportedReason: "class-mismatch",
      incomplete: false,
      hasResiduals: false,
    })
  })

  it("hands the declared broadcaster version to SIPA discovery", async () => {
    createMock.mockResolvedValue(0n)
    const sources = vi.fn(async () => [])
    await probeHistoricResiduals(
      deps({ sipaDiscovery: { sources, scanRange: vi.fn(), balance: vi.fn(), claimed: vi.fn() } }),
    )
    expect(sources).toHaveBeenCalledWith(
      expect.objectContaining({ l2Token: HISTORIC_L2_TOKEN }),
      SUPPORTED_VERSIONS.broadcaster,
    )
  })

  it("attributes paylink rows by tokenAddress, with timestamp fallback for legacy rows", async () => {
    createMock.mockResolvedValue(0n)
    const rows = [
      payRow({ tokenAddress: HISTORIC_L2_TOKEN.toUpperCase() }), // matches (case-insensitive)
      payRow({ tokenAddress: "0x" + "02".repeat(32) }), // current-deployment row — excluded
      payRow({}), // legacy, pre-roll timestamp — included via fallback
      payRow({ timestamp: Date.parse("2026-08-15T00:00:00Z") }), // legacy, post-roll — excluded
      payRow({ tokenAddress: HISTORIC_L2_TOKEN, isClaimed: true }), // ineligible — excluded
    ]
    const [summary] = await probeHistoricResiduals(deps({ rows }))
    expect(summary!.paylinkEscrows).toBe(2)
    expect(summary!.hasResiduals).toBe(true)
  })

  it("a failing balance probe never hides the paylink residuals", async () => {
    createMock.mockRejectedValue(new Error("pxe down"))
    const rows = [payRow({ tokenAddress: HISTORIC_L2_TOKEN })]
    const [summary] = await probeHistoricResiduals(deps({ rows }))
    expect(summary!.balance).toBe(0n)
    expect(summary!.paylinkEscrows).toBe(1)
    expect(summary!.hasResiduals).toBe(true)
  })

  it("finds an in-transit SIPA from broadcaster sources with no wallet records", async () => {
    createMock.mockResolvedValue(0n)
    const sipaAddress = "0x" + "77".repeat(20)
    const getContractEvents = vi.fn(async () => [])
    const [summary] = await probeHistoricResiduals(
      deps({
        publicClient: { getContractEvents } as never,
        sipaDiscovery: {
          scanRange: async () => ({ fromBlock: 10n, toBlock: 20n }),
          sources: async () => [
            {
              sipaAddress,
              recipientL2Address: account.getAddress().toString(),
              messageSecret: "0x01",
              origin: "broadcaster-note",
            },
          ],
          balance: async () => 55n,
          claimed: async () => false,
        },
      }),
    )

    expect(summary).toMatchObject({ sweptDeposits: 0, inTransitDeposits: 1, hasResiduals: true })
    expect(getContractEvents).toHaveBeenCalledWith(
      expect.objectContaining({ fromBlock: 10n, toBlock: 20n }),
    )
  })

  it("reports an incomplete probe when the SIPA scan fails, so the modal still shows — supported, not unsupported", async () => {
    createMock.mockResolvedValue(0n)
    const [summary] = await probeHistoricResiduals(
      deps({
        publicClient: { getContractEvents: async () => Promise.reject(new Error("429")) } as never,
        sipaDiscovery: {
          scanRange: async () => ({ fromBlock: 0n, toBlock: 20n }),
          sources: async () => [
            {
              sipaAddress: "0x" + "77".repeat(20),
              recipientL2Address: account.getAddress().toString(),
              messageSecret: "0x01",
              origin: "broadcaster-note",
            },
          ],
          balance: async () => 0n,
          claimed: async () => false,
        },
      }),
    )
    expect(summary).toMatchObject({
      incomplete: true,
      unsupported: false,
      hasResiduals: true,
      inTransitDeposits: 0,
    })
  })

  it("probes every retired deployment when two rolls separate the funds from current (A → B → C)", async () => {
    const tokenA = HISTORIC_L2_TOKEN
    const tokenB = "0x" + "03".repeat(32)
    createMock.mockImplementation(async (token: { address: { toString(): string } }) =>
      token.address.toString() === tokenA ? 7n : 0n,
    )
    const summaries = await probeHistoricResiduals(
      deps({
        current: tuple({ timestamp: CURRENT_TS, l2Token: "0x" + "04".repeat(32) }),
        historic: [tuple({ l2Token: tokenB, portal: "0x" + "bb".repeat(20) }), tuple()],
      }),
    )
    expect(summaries.map((s) => [s.tuple.l2Token, s.balance, s.hasResiduals])).toEqual([
      [tokenB, 0n, false],
      [tokenA, 7n, true],
    ])
  })

  it("reports nothing when every probe is clean", async () => {
    createMock.mockResolvedValue(0n)
    const [summary] = await probeHistoricResiduals(deps())
    expect(summary!.hasResiduals).toBe(false)
  })
})

describe("countPendingWithdrawals", () => {
  it("counts only non-terminal withdrawals", () => {
    const rec = (phase: string) => ({ phase } as never)
    const phases = ["submitting", "l2_mined", "awaiting_proven", "finalizing_l1", "done", "failed"]
    expect(countPendingWithdrawals(phases.map(rec))).toBe(4)
    expect(countPendingWithdrawals([])).toBe(0)
  })
})

describe("probeHistoricResiduals — locked paylinks", () => {
  it("reports a within-window paylink as locked, not as a refundable escrow", async () => {
    createMock.mockResolvedValue(0n)
    const nowSec = Math.floor(Date.parse("2026-08-15T00:00:00Z") / 1000)
    const locked = payRow({ tokenAddress: HISTORIC_L2_TOKEN, untilClaimable: nowSec + 3600 })
    const [summary] = await probeHistoricResiduals(deps({ rows: [locked], nowSec }))
    expect(summary!.paylinkEscrows).toBe(0)
    expect(summary!.lockedPaylinks).toEqual([locked])
    expect(summary!.paylinkCandidates).toEqual([locked])
    expect(summary!.hasResiduals).toBe(true)
  })

  it("leaves paylinks unclassified but still recorded when chain time is unknown", async () => {
    createMock.mockResolvedValue(0n)
    const escrowed = payRow({ tokenAddress: HISTORIC_L2_TOKEN, untilClaimable: 1 })
    const claimed = payRow({ tokenAddress: HISTORIC_L2_TOKEN, isClaimed: true })
    const [summary] = await probeHistoricResiduals(
      deps({ rows: [escrowed, claimed], nowSec: null }),
    )
    expect(summary!.paylinkEscrows).toBe(0)
    expect(summary!.lockedPaylinks).toEqual([])
    expect(summary!.paylinkCandidates).toEqual([escrowed])
    expect(summary!.hasResiduals).toBe(true)
  })
})
