/**
 * A creator refund runs through the deployment that holds the escrow's token: the live deps for
 * the current token (or an unknown/delisted one), the retired tuple's token service, TEE signer,
 * and FPC target for a historic token.
 */
import { describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  findHistoricTuple: vi.fn(),
  historicTokenContext: vi.fn(),
  historicSponsorTargets: vi.fn(),
}))
vi.mock("../src/features/migration/historicTokenContext", () => ({
  findHistoricTuple: h.findHistoricTuple,
  historicTokenContext: h.historicTokenContext,
  historicSponsorTargets: h.historicSponsorTargets,
}))

const { refundDepsForRow } = await import("../src/features/paylink/sponsoredPaylink")
type SponsoredPaylinkDeps = Parameters<typeof refundDepsForRow>[0]

const CURRENT = "0x" + "02".repeat(32)
const HISTORIC = "0x" + "01".repeat(32)
const liveDeps = {
  wallet: {},
  account: {},
  tokenService: { tokenAddressOrNull: { toString: () => CURRENT } },
  contractService: {},
  teeSigner: { live: true },
  rollupAddress: "0xrollup",
} as unknown as SponsoredPaylinkDeps
const row = (tokenAddress?: string) => ({ tokenAddress } as never)

describe("refundDepsForRow", () => {
  it("keeps the live deps for the current token, a row without one, or no row", async () => {
    for (const r of [row(CURRENT.toUpperCase()), row(undefined), null]) {
      const out = await refundDepsForRow(liveDeps, r)
      expect(out.deps).toBe(liveDeps)
      expect(out.sponsorTargets).toBeUndefined()
    }
    expect(h.findHistoricTuple).not.toHaveBeenCalled()
  })

  it("swaps in the retired tuple's token service, signer, and FPC target for a historic token", async () => {
    const tuple = { l2Token: HISTORIC, portal: "0xportal" }
    const context = { tokenService: { historic: true }, teeSigner: { historic: true } }
    h.findHistoricTuple.mockResolvedValueOnce(tuple)
    h.historicTokenContext.mockResolvedValueOnce(context)
    h.historicSponsorTargets.mockReturnValueOnce(["target"])
    const out = await refundDepsForRow(liveDeps, row(HISTORIC))
    expect(h.findHistoricTuple).toHaveBeenCalledWith(HISTORIC)
    expect(h.historicTokenContext).toHaveBeenCalledWith(liveDeps.wallet, liveDeps.account, tuple)
    expect(out.deps).toMatchObject({ ...context, contractService: liveDeps.contractService })
    expect(out.sponsorTargets).toEqual(["target"])
  })

  it("falls back to the live deps when the token is not a listed deployment", async () => {
    h.findHistoricTuple.mockResolvedValueOnce(null)
    const out = await refundDepsForRow(liveDeps, row("0x" + "03".repeat(32)))
    expect(out.deps).toBe(liveDeps)
    expect(out.sponsorTargets).toBeUndefined()
  })
})
