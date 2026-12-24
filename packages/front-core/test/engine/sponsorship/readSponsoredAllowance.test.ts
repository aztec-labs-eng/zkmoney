/**
 * Where the allowance is read: on the ClaimFPC instance, rail and payer the account's sponsored
 * batches use. While registration is pending no context is composed yet, so the rail's own answers
 * (it reports no subscription).
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { registrationPendingError } from "../../../src/engine/sponsorship/registrationRail"
import { readSponsoredAllowance } from "../../../src/engine/sponsorship/readAllowance"

const AZTEC = 10n ** 18n
const held: ClaimFpcAllowance = {
  subscribed: true,
  spendable: 487n * AZTEC,
  allowance: 500n * AZTEC,
  refillPeriod: 86_400,
}
const readClaimFpcAllowance = vi.fn(async () => held)

const user = { toString: () => "0xuser" }
const claimSponsorContext = vi.fn()
const claimSponsorRail = vi.fn()
const deps = {
  wallet: {},
  account: { getAddress: () => user },
  contractService: {},
  session: { page: { sponsors: { context: claimSponsorContext, rail: claimSponsorRail } } },
} as never
const sponsor = (address: string, railId: number) => ({
  fpcAddress: { toString: () => address },
  fpcArtifact: { name: address },
  railId,
})

describe("readSponsoredAllowance", () => {
  beforeEach(() => vi.clearAllMocks())

  it("reads the instance and rail the account's batches use, in AZTEC", async () => {
    claimSponsorContext.mockResolvedValueOnce(sponsor("0xfpc", 1))
    const read = await readSponsoredAllowance(deps, readClaimFpcAllowance)
    expect(claimSponsorContext).toHaveBeenCalledWith(deps, "registered")
    expect(readClaimFpcAllowance).toHaveBeenCalledWith(
      {},
      expect.anything(),
      { name: "0xfpc" },
      user,
      1,
    )
    expect(read).toEqual({ fpcAddress: "0xfpc", railId: 1, payer: "0xuser", allowance: held })
  })

  it("reads the payer's note when the context names one", async () => {
    const payer = { toString: () => "0xpayer" }
    claimSponsorContext.mockResolvedValueOnce({ ...sponsor("0xfpc", 1), payer })
    const read = await readSponsoredAllowance(deps, readClaimFpcAllowance)
    expect(readClaimFpcAllowance).toHaveBeenCalledWith(
      {},
      expect.anything(),
      { name: "0xfpc" },
      payer,
      1,
    )
    expect(read.payer).toBe("0xpayer")
  })

  it("reads the rail's own context while registration is pending", async () => {
    claimSponsorContext.mockRejectedValueOnce(registrationPendingError({ pending: "message" }))
    claimSponsorRail.mockResolvedValueOnce({ sponsor: sponsor("0xcurrent", 1), rail: {} })
    const read = await readSponsoredAllowance(deps, readClaimFpcAllowance)
    expect(claimSponsorRail).toHaveBeenCalledWith(deps, "registered")
    expect(read.fpcAddress).toBe("0xcurrent")
  })

  it("surfaces any other failure as a failed read", async () => {
    const failure = new Error("L1 unreachable")
    claimSponsorContext.mockRejectedValueOnce(failure)
    await expect(readSponsoredAllowance(deps, readClaimFpcAllowance)).rejects.toBe(failure)
    expect(claimSponsorRail).not.toHaveBeenCalled()
  })
})
