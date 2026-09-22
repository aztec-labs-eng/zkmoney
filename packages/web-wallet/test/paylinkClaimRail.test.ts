/**
 * Who pays for a sponsored L2 claim. The link's voucher pays while the escrow holds one; only a read
 * that succeeded can say it does not. A read that failed leaves a claimer with a registered rail on
 * that rail, and stops one without on a retryable error rather than a refusal.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { UnknownRailError } from "@obsidion/sdk"

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))
const VOUCHER = { fpcAddress: {}, fpcArtifact: {}, railId: 2 }
const REGISTERED = { fpcAddress: {}, fpcArtifact: {}, railId: 1 }
const { claimSponsorRail, claimSponsorContext } = vi.hoisted(() => ({
  claimSponsorRail: vi.fn(),
  claimSponsorContext: vi.fn(),
}))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorRail,
  claimSponsorContext,
  noteSubscribed: vi.fn(),
}))
const { paylinkVoucherUses } = vi.hoisted(() => ({ paylinkVoucherUses: vi.fn() }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  paylinkVoucherUses,
}))

const { claimRail, VoucherReadError } = await import("../src/features/paylink/sponsoredPaylink")

const deps = { wallet: {}, account: { getAddress: () => ({}) }, contractService: {} } as never
const params = {} as never
const noRegisteredRail = new Error("not subscribed on the registered rail")

describe("claimRail", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    claimSponsorRail.mockResolvedValue({ sponsor: VOUCHER, rail: {} })
    claimSponsorContext.mockResolvedValue(REGISTERED)
  })

  it("rides the voucher while the escrow still holds a use", async () => {
    paylinkVoucherUses.mockResolvedValueOnce(1)
    expect(await claimRail(deps, params)).toEqual({ sponsor: VOUCHER, voucherRail: VOUCHER })
  })

  it("falls back to the registered rail once a read confirms the voucher is spent", async () => {
    paylinkVoucherUses.mockResolvedValueOnce(0)
    expect(await claimRail(deps, params)).toEqual({ sponsor: REGISTERED, voucherRail: undefined })
  })

  it("keeps a registered claimer on their own rail when the voucher cannot be read", async () => {
    paylinkVoucherUses.mockRejectedValueOnce(new Error("PXE is busy"))
    expect(await claimRail(deps, params)).toEqual({ sponsor: REGISTERED, voucherRail: undefined })
  })

  it("stops a claimer with no rail of their own on the read's error, not a refusal", async () => {
    paylinkVoucherUses.mockRejectedValueOnce(new Error("PXE is busy"))
    claimSponsorContext.mockRejectedValueOnce(noRegisteredRail)
    const failure = await claimRail(deps, params).catch((err: unknown) => err)
    expect(failure).toBeInstanceOf(VoucherReadError)
    expect((failure as Error).message).toMatch(/couldn't check whether this link still pays/)
    expect((failure as Error).cause).toEqual(new Error("PXE is busy"))
  })

  it("treats a voucher rail that cannot be resolved the same as an unreadable voucher", async () => {
    claimSponsorRail.mockRejectedValueOnce(new Error("record read timed out"))
    claimSponsorContext.mockRejectedValueOnce(noRegisteredRail)
    await expect(claimRail(deps, params)).rejects.toBeInstanceOf(VoucherReadError)
    expect(paylinkVoucherUses).not.toHaveBeenCalled()
  })

  it("on a deployment without a voucher rail the registered rail is the only one, and its error stands", async () => {
    claimSponsorRail.mockRejectedValueOnce(new UnknownRailError("voucher", ["registered"]))
    expect(await claimRail(deps, params)).toEqual({ sponsor: REGISTERED, voucherRail: undefined })
    claimSponsorRail.mockRejectedValueOnce(new UnknownRailError("voucher", ["registered"]))
    claimSponsorContext.mockRejectedValueOnce(noRegisteredRail)
    await expect(claimRail(deps, params)).rejects.toBe(noRegisteredRail)
  })
})
