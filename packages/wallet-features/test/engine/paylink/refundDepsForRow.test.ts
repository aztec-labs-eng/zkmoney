/**
 * A creator refund runs through the deployment that holds the escrow's token: the live deps for
 * the current token (or an unknown/delisted one), the retired generation's token service, TEE
 * signer and tuple for a historic token.
 */
import { describe, expect, it, vi } from "vitest"
import { refundDepsForRow } from "../../../src/engine/paylink/sponsoredPaylink"

type SponsoredPaylinkDeps = Parameters<typeof refundDepsForRow>[0]
type HistoricReads = NonNullable<Parameters<typeof refundDepsForRow>[2]>

const CURRENT = "0x" + "02".repeat(32)
const HISTORIC = "0x" + "01".repeat(32)
const DELISTED = "0x" + "03".repeat(32)
const liveDeps = {
  wallet: {},
  account: {},
  tokenService: { tokenAddressOrNull: { toString: () => CURRENT } },
  contractService: {},
  teeSigner: { live: true },
  rollupAddress: "0xrollup",
  session: { page: { config: {}, chain: { reads: true } } },
} as unknown as SponsoredPaylinkDeps
const row = (tokenAddress?: string) => ({ tokenAddress } as never)

/** Retired generations that list `tuple`, whose token context is `context`. */
const generations = (tuple: unknown, context: unknown = {}) => ({
  findHistoricTuple: vi.fn(async () => tuple),
  historicTokenContext: vi.fn(async () => context),
})

describe("refundDepsForRow", () => {
  it("swaps in the retired generation's token service, signer, and tuple for a historic token", async () => {
    const tuple = { l2Token: HISTORIC, portal: "0xportal" }
    const context = { tokenService: { historic: true }, teeSigner: { historic: true } }
    const reads = generations(tuple, context)
    const out = await refundDepsForRow(liveDeps, row(HISTORIC), reads as unknown as HistoricReads)
    expect(reads.findHistoricTuple).toHaveBeenCalledWith({}, HISTORIC)
    expect(reads.historicTokenContext).toHaveBeenCalledWith(
      liveDeps.session.page.chain,
      liveDeps.wallet,
      liveDeps.account,
      tuple,
    )
    expect(out.deps).toMatchObject({ ...context, contractService: liveDeps.contractService })
    expect(out.tuple).toBe(tuple)
  })

  it("refuses a token that is not a listed deployment", async () => {
    const reads = generations(null) as unknown as HistoricReads
    await expect(refundDepsForRow(liveDeps, row(DELISTED), reads)).rejects.toThrow(DELISTED)
  })
})
