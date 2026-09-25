/**
 * Whether a link being created can carry a cash-out voucher.
 *
 * The gift is a second use of the creator's own allowance, so promising one the allowance cannot
 * cover would fail the whole create — the link would never exist. A creator who is not subscribed
 * yet counts as able (the create subscribes), and so does one whose spent allowance the create
 * renews. A stored 0 an older ClaimFPC cannot place stays conservative.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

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

const summary = (over: Record<string, unknown>) => ({
  source: "summary",
  subscribed: true,
  uses: 0,
  maxTx: 100,
  refillPeriod: 86_400,
  nextUses: 0,
  renewsAt: 90_000,
  spendable: false,
  available: 0,
  anchor: { blockNumber: 1, timestamp: 50_000 },
  ...over,
})

describe("voucherAvailable", () => {
  beforeEach(() => vi.clearAllMocks())

  it("gifts when the allowance covers the create and the gift both", async () => {
    readClaimFpcAllowance.mockResolvedValueOnce(
      summary({ uses: 2, nextUses: 2, spendable: true, available: 2 }),
    )
    expect(await voucherAvailable(deps)).toBe(true)
  })

  it("withholds the gift when only the create itself is covered", async () => {
    readClaimFpcAllowance.mockResolvedValueOnce(
      summary({ uses: 1, nextUses: 1, spendable: true, available: 1 }),
    )
    expect(await voucherAvailable(deps)).toBe(false)
  })

  it("gifts for a creator whose first batch is the one that subscribes them", async () => {
    readClaimFpcAllowance.mockResolvedValueOnce(summary({ subscribed: false, renewsAt: undefined }))
    expect(await voucherAvailable(deps)).toBe(true)
  })

  it("gifts when the create renews a spent allowance", async () => {
    // A stored 0 past its renewal time: the create's batch renews it and the gift pops the next use.
    readClaimFpcAllowance.mockResolvedValueOnce(
      summary({ spendable: true, available: 100, anchor: { blockNumber: 2, timestamp: 90_000 } }),
    )
    expect(await voucherAvailable(deps)).toBe(true)
  })

  it("withholds the gift from a subscriber whose allowance renews later", async () => {
    readClaimFpcAllowance.mockResolvedValueOnce(summary({}))
    expect(await voucherAvailable(deps)).toBe(false)
  })

  it("withholds the gift when an older ClaimFPC cannot say whether a stored 0 renews", async () => {
    readClaimFpcAllowance.mockResolvedValueOnce({
      source: "legacy",
      subscribed: true,
      uses: 0,
      maxTx: 100,
      refillPeriod: 86_400,
    })
    expect(await voucherAvailable(deps)).toBe(false)
  })

  it("withholds the gift where the deployment offers no voucher rail", async () => {
    // `railByName` throws on a name the manifest does not carry — an older deployment.
    claimSponsorRail.mockRejectedValueOnce(new Error("no rail named voucher"))
    expect(await voucherAvailable(deps)).toBe(false)
  })

  it("withholds the gift when the allowance cannot be read", async () => {
    readClaimFpcAllowance.mockRejectedValueOnce(new Error("PXE is busy"))
    expect(await voucherAvailable(deps)).toBe(false)
  })
})
