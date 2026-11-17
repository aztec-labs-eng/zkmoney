// @vitest-environment node
/**
 * Whether a link being created can carry a cash-out voucher.
 *
 * The gift is a second use of the creator's own allowance, so promising one the allowance cannot
 * cover would fail the whole create: the link would never exist. A creator who is not subscribed
 * yet counts as able (the create subscribes). A stored 0 stays conservative: the read cannot say
 * whether the create renews it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const { claimSponsorRail, readClaimFpcAllowance } = vi.hoisted(() => ({
  claimSponsorRail: vi.fn(async (_wallet: unknown, _contracts: unknown, rail: string) => ({
    sponsor: { fpcAddress: {}, fpcArtifact: {}, railId: rail === "voucher" ? 2 : 1 },
    rail: {},
  })),
  readClaimFpcAllowance: vi.fn(),
}))
async function sdkMock(importOriginal: () => Promise<typeof import("@obsidion/sdk")>) {
  return { ...(await importOriginal()), claimSponsorRail, readClaimFpcAllowance }
}
vi.mock("@obsidion/sdk", sdkMock) // debt-check-ignore: the voucher rule takes no ClaimFPC seam; moved with it from web-wallet's paylinkVoucherAvailable test

import { paylinkVoucherAvailable } from "../../src/core/sponsorship/voucher"

const deps = { wallet: {}, contractService: {}, account: { getAddress: () => ({}) } } as never

const allowance = (over: Record<string, unknown>) => ({
  subscribed: true,
  uses: 0,
  maxTx: 100,
  refillPeriod: 86_400,
  ...over,
})

describe("paylinkVoucherAvailable", () => {
  beforeEach(() => vi.clearAllMocks())

  it.each([
    ["gifts when the allowance covers the create and the gift both", allowance({ uses: 2 }), true],
    [
      "gifts when the create subscribes to a whole allowance",
      allowance({ subscribed: false }),
      true,
    ],
    ["withholds the gift when only the create itself is covered", allowance({ uses: 1 }), false],
    [
      "withholds the gift on a stored zero, since the read cannot say whether the create renews it",
      allowance({}),
      false,
    ],
  ])("%s", async (_, read, gifts) => {
    readClaimFpcAllowance.mockResolvedValueOnce(read)
    expect(await paylinkVoucherAvailable(deps)).toBe(gifts)
  })

  it("withholds the gift when the allowance cannot be read", async () => {
    readClaimFpcAllowance.mockRejectedValueOnce(new Error("PXE is busy"))
    expect(await paylinkVoucherAvailable(deps)).toBe(false)
  })

  it("withholds the gift where the deployment offers no voucher rail", async () => {
    claimSponsorRail.mockRejectedValueOnce(new Error("no rail named voucher"))
    readClaimFpcAllowance.mockResolvedValueOnce(allowance({ uses: 2 }))
    expect(await paylinkVoucherAvailable(deps)).toBe(false)
  })
})
