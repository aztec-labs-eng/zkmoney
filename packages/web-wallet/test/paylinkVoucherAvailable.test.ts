/**
 * Whether a link being created can carry a cash-out voucher.
 *
 * The gift is a second use of the creator's own allowance, so promising one the allowance cannot
 * cover would fail the whole create. Unreadable checks and unknown renewals retain the gift;
 * only an explicit missing rail or known allowance shortfall disables it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { UnknownRailError } from "@obsidion/sdk"

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))
const { claimSponsorRail } = vi.hoisted(() => ({
  claimSponsorRail: vi.fn(async (_deps: unknown, rail: string) => ({
    sponsor: { fpcAddress: {}, fpcArtifact: {}, railId: rail === "voucher" ? 2 : 1 },
    rail: {},
  })),
}))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorRail,
  claimSponsorContext: vi.fn(),
  noteSubscribed: vi.fn(),
}))
const { readClaimFpcAllowance } = vi.hoisted(() => ({
  readClaimFpcAllowance: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  readClaimFpcAllowance,
}))

const { voucherAvailable } = await import("../src/features/paylink/sponsoredPaylink")

const deps = { wallet: {}, account: { getAddress: () => ({}) }, contractService: {} } as never

const allowance = (over: Record<string, unknown>) => ({
  subscribed: true,
  uses: 0,
  maxTx: 100,
  refillPeriod: 86_400,
  ...over,
})

describe("voucherAvailable", () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.useRealTimers())

  it("gifts when the allowance covers the create and the gift both", async () => {
    readClaimFpcAllowance.mockResolvedValueOnce(allowance({ uses: 2 }))
    expect(await voucherAvailable(deps)).toBe(true)
  })

  it("withholds the gift when only the create itself is covered", async () => {
    readClaimFpcAllowance.mockResolvedValueOnce(allowance({ uses: 1 }))
    expect(await voucherAvailable(deps)).toBe(false)
  })

  it("gifts for a creator whose first batch is the one that subscribes them", async () => {
    readClaimFpcAllowance.mockResolvedValueOnce(allowance({ subscribed: false }))
    expect(await voucherAvailable(deps)).toBe(true)
  })

  it("keeps the gift when a stored zero may renew during creation", async () => {
    readClaimFpcAllowance.mockResolvedValueOnce(allowance({}))
    expect(await voucherAvailable(deps)).toBe(true)
  })

  it("withholds the gift when an exhausted allowance cannot renew", async () => {
    readClaimFpcAllowance.mockResolvedValueOnce(allowance({ refillPeriod: 0 }))
    expect(await voucherAvailable(deps)).toBe(false)
  })

  it("withholds the gift where the deployment offers no voucher rail", async () => {
    // `railByName` throws on a name the manifest does not carry — an older deployment.
    claimSponsorRail.mockRejectedValueOnce(new UnknownRailError("voucher", ["registered"]))
    expect(await voucherAvailable(deps)).toBe(false)
  })

  it("keeps the gift when the allowance cannot be read", async () => {
    readClaimFpcAllowance.mockRejectedValueOnce(new Error("PXE is busy"))
    expect(await voucherAvailable(deps)).toBe(true)
  })

  it("keeps the gift when the deployment's rails cannot be read", async () => {
    claimSponsorRail.mockRejectedValueOnce(new Error("manifest unavailable"))
    expect(await voucherAvailable(deps)).toBe(true)
  })

  it("keeps the gift when the availability check times out", async () => {
    vi.useFakeTimers()
    readClaimFpcAllowance.mockReturnValueOnce(new Promise(() => {}))
    const checking = voucherAvailable(deps)
    await vi.advanceTimersByTimeAsync(8_000)
    expect(await checking).toBe(true)
  })
})
