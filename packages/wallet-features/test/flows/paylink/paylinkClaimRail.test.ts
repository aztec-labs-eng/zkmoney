/**
 * Who pays for a sponsored L2 claim. A registered account rides its own rail; the link's voucher is
 * for an account with no rail yet, and the only payer of a claim that funds a registration. Only a
 * read that succeeded can say the voucher is spent: a read that failed stops the claim on a
 * retryable error rather than a refusal.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { registrationPendingError } from "@obsidion/front-core/headless"
import { claimRail as railOf } from "../../../src/flows/paylink/sponsoredPaylink"

const VOUCHER = { fpcAddress: {}, fpcArtifact: {}, railId: 2 }
const REGISTERED = { fpcAddress: {}, fpcArtifact: {}, railId: 1 }
/** The escrow's voucher read: how many sponsored transactions the link still holds. */
const paylinkVoucherUses = vi.fn()
const claimRail: typeof railOf = (deps, params, fundRegistration) =>
  railOf(deps, params, fundRegistration, paylinkVoucherUses)

const claimSponsorRail = vi.fn()
const claimSponsorContext = vi.fn()
const deps = {
  wallet: {},
  account: { getAddress: () => ({}) },
  contractService: {},
  session: { page: { sponsors: { rail: claimSponsorRail, context: claimSponsorContext } } },
} as never
const params = {} as never
const noRegisteredRail = registrationPendingError({ pending: "message" })
const unreadable = new Error("PXE is busy")

describe("claimRail — an ordinary claim", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    claimSponsorRail.mockResolvedValue({ sponsor: VOUCHER, rail: {} })
    claimSponsorContext.mockResolvedValue(REGISTERED)
  })

  it("rides the claimer's registered rail without touching the voucher", async () => {
    expect(await claimRail(deps, params, false)).toEqual({
      sponsor: REGISTERED,
      voucherRail: undefined,
    })
    expect(paylinkVoucherUses).not.toHaveBeenCalled()
  })

  it("stops on the read's error when the voucher cannot be read, not on the refusal", async () => {
    claimSponsorContext.mockRejectedValueOnce(noRegisteredRail)
    paylinkVoucherUses.mockRejectedValueOnce(unreadable)
    const failure = await claimRail(deps, params, false).catch((err: unknown) => err)
    expect(failure).toMatchObject({ code: "paylink.voucherUnread" })
    expect((failure as Error).cause).toBe(unreadable)
  })

  it("fails with the rail read's own error and never reads the voucher", async () => {
    const offline = new Error("fetch failed")
    const voucherUses = vi.fn(async () => 1)
    claimSponsorContext.mockRejectedValueOnce(offline)
    await expect(railOf(deps, params, false, voucherUses)).rejects.toBe(offline)
    expect(claimSponsorRail).not.toHaveBeenCalled()
    expect(voucherUses).not.toHaveBeenCalled()
  })

  it("fails with a coded rail error other than a pending registration and never reads the voucher", async () => {
    const timedOut = new WalletError("timeout", "rail read")
    const voucherUses = vi.fn(async () => 1)
    claimSponsorContext.mockRejectedValueOnce(timedOut)
    await expect(railOf(deps, params, false, voucherUses)).rejects.toBe(timedOut)
    expect(claimSponsorRail).not.toHaveBeenCalled()
    expect(voucherUses).not.toHaveBeenCalled()
  })

  it("treats a voucher rail that cannot be resolved as an unreadable voucher", async () => {
    claimSponsorContext.mockRejectedValueOnce(noRegisteredRail)
    claimSponsorRail.mockRejectedValueOnce(new Error("record read timed out"))
    await expect(claimRail(deps, params, false)).rejects.toMatchObject({
      code: "paylink.voucherUnread",
    })
    expect(paylinkVoucherUses).not.toHaveBeenCalled()
  })
})

describe("claimRail — a claim that funds the registration", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    claimSponsorRail.mockResolvedValue({ sponsor: VOUCHER, rail: {} })
    claimSponsorContext.mockResolvedValue(REGISTERED)
  })

  it("rides the voucher and never the registered rail", async () => {
    paylinkVoucherUses.mockResolvedValueOnce(1)
    expect(await claimRail(deps, params, true)).toEqual({ sponsor: VOUCHER, voucherRail: VOUCHER })
    expect(claimSponsorContext).not.toHaveBeenCalled()
  })

  it("stops on the read's error when the voucher cannot be read, never calling it spent", async () => {
    paylinkVoucherUses.mockRejectedValueOnce(unreadable)
    const failure = await claimRail(deps, params, true).catch((err: unknown) => err)
    expect(failure).toMatchObject({ code: "paylink.voucherUnread" })
    expect((failure as Error).message).not.toMatch(/spent/)
    claimSponsorRail.mockRejectedValueOnce(new Error("record read timed out"))
    await expect(claimRail(deps, params, true)).rejects.toMatchObject({
      code: "paylink.voucherUnread",
    })
  })

  it("stops with the read's error once a voucher read never answers", async () => {
    vi.useFakeTimers()
    paylinkVoucherUses.mockReturnValueOnce(new Promise<never>(() => {}))
    const failure = claimRail(deps, params, true).catch((err: unknown) => err)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await failure).toMatchObject({ code: "paylink.voucherUnread" })
    expect(((await failure) as Error).cause).toMatchObject({ code: "timeout" })
    vi.useRealTimers()
  })
})
