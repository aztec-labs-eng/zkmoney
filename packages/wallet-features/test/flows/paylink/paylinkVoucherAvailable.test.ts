/**
 * Whether a link being created can carry a cash-out voucher.
 *
 * The gift charges the creator's own allowance with the voucher rail's whole allowance, beside the
 * create batch's own L2 fee, so promising one the allowance cannot cover would fail the whole
 * create — the link would never exist. A creator who is not subscribed yet holds the whole
 * allowance once the create subscribes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { fixed } from "@obsidion/front-core/headless"
import { BATCH_FEE_ROOM } from "@obsidion/sdk"
import { voucherAvailable as availableFor } from "../../../src/flows/paylink/sponsoredPaylink"

/** The creator's ClaimFPC allowance on its registered rail. */
const readClaimFpcAllowance = vi.fn()
const voucherAvailable = (deps: Parameters<typeof availableFor>[0]) =>
  availableFor(deps, readClaimFpcAllowance)

/** What a gift charges the create batch: the voucher rail's allowance, in AZTEC base units. */
const GIFT = 250n * 10n ** 18n
const REGISTERED = 2n * GIFT
/** The least that pays for a create batch that gifts a voucher. */
const LEAST = GIFT + BATCH_FEE_ROOM

const claimSponsorRail = async (_deps: unknown, rail: string) => ({
  sponsor: { fpcAddress: {}, fpcArtifact: {}, railId: rail === "voucher" ? 2 : 1 },
  rail: { allowance: rail === "voucher" ? GIFT : REGISTERED },
})

/** The session's services, each ready, and its page's sponsor reads. */
const deps = {
  session: {
    page: { sponsors: { rail: claimSponsorRail } },
    wallet: fixed("wallet", {}),
    account: fixed("account", { getAddress: () => ({}) }),
    contractService: fixed("contractService", {}),
    token: fixed("token", {}),
    teeSigner: fixed("teeSigner", {}),
  },
} as never

const allowance = (over: Record<string, unknown>) => ({
  subscribed: true,
  spendable: 0n,
  allowance: REGISTERED,
  refillPeriod: 86_400,
  ...over,
})

describe("voucherAvailable", () => {
  beforeEach(() => vi.clearAllMocks())

  it.each([
    ["what is left covers the gift and the fee", allowance({ spendable: LEAST }), true],
    ["what is left does not", allowance({ spendable: LEAST - 1n }), false],
    [
      "the create subscribes to an allowance that covers it",
      allowance({ subscribed: false }),
      true,
    ],
    [
      "the create subscribes to an allowance that does not",
      allowance({ subscribed: false, allowance: LEAST - 1n }),
      false,
    ],
    ["a spent allowance never refills", allowance({ refillPeriod: 0 }), false],
  ])("answers for a creator where %s", async (_case, read, gifts) => {
    readClaimFpcAllowance.mockResolvedValueOnce(read)
    expect(await voucherAvailable(deps)).toBe(gifts)
  })

  it("withholds the gift when the allowance cannot be read", async () => {
    readClaimFpcAllowance.mockRejectedValueOnce(new Error("PXE is busy"))
    expect(await voucherAvailable(deps)).toBe(false)
  })
})
