/**
 * A creator refund runs through the deployment that holds the escrow's token: the live deps for
 * the current token (or an unknown/delisted one), the retired generation's token service, TEE
 * signer and tuple for a historic token.
 */
import { describe, expect, it, vi } from "vitest"
import { refundDepsForRow, type LinkRecoveryDeps } from "../../src/engine/linkRecovery"

const CURRENT = "0x" + "02".repeat(32)
const HISTORIC = "0x" + "01".repeat(32)
const historic = vi.fn()
const liveDeps = {
  wallet: {},
  account: {},
  tokenService: { tokenAddressOrNull: { toString: () => CURRENT } },
  contractService: {},
  teeSigner: { live: true },
  historic,
} as unknown as LinkRecoveryDeps
const row = (tokenAddress?: string) => ({ tokenAddress } as never)

describe("refundDepsForRow", () => {
  it("swaps in the retired generation's token service, signer, and tuple for a historic token", async () => {
    const tuple = { l2Token: HISTORIC, portal: "0xportal" }
    const context = { tokenService: { historic: true }, teeSigner: { historic: true } }
    historic.mockResolvedValueOnce({ tuple, ...context })
    const out = await refundDepsForRow(liveDeps, row(HISTORIC))
    expect(historic).toHaveBeenCalledWith(HISTORIC)
    expect(out.deps).toMatchObject({ ...context, contractService: liveDeps.contractService })
    expect(out.tuple).toBe(tuple)
  })

  it("refuses a token that is not a listed deployment", async () => {
    historic.mockResolvedValueOnce(undefined)
    await expect(refundDepsForRow(liveDeps, row("0x" + "03".repeat(32)))).rejects.toMatchObject({
      code: "config.invalid",
    })
  })
})
