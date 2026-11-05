/**
 * The reader against every vault the sandbox lists: a limit a vault has is read, and one it lacks
 * reads as unbounded. Needs `pnpm sandbox:up`.
 */
import { describe, expect, it } from "vitest"
import { getAddress, maxUint256, toFunctionSelector } from "viem"
import type { Address } from "viem"
import { erc4626Reader } from "../../../src/oxide/holdings/terms/erc4626.js"
import { sandboxYieldHoldings } from "../../utils/relayer/liveMoveSandbox.js"

const { feature, holdings, client } = await sandboxYieldHoldings()
const HOLDER = getAddress(feature.adapters.portalDeposit)

/** Whether `vault`'s code dispatches `signature`. */
async function has(vault: Address, signature: string): Promise<boolean> {
  const code = await client.getCode({ address: vault })
  return code?.includes(toFunctionSelector(signature).slice(2)) ?? false
}

describe.each(holdings.map((p) => [p.id, getAddress(p.held.underlying)] as const))(
  "erc4626Reader on %s",
  (_, vault) => {
    const reader = erc4626Reader(client, vault)

    it.each([
      ["maxDeposit", "maxDeposit(address)"],
      ["maxRedeem", "maxRedeem(address)"],
    ] as const)("reads %s, or unbounded where the vault lacks it", async (limit, signature) => {
      const read = await reader[limit](HOLDER)
      if (!(await has(vault, signature))) expect(read).toBe(maxUint256)
      else expect(typeof read).toBe("bigint")
    })

    it("reads its asset and both rates", async () => {
      expect(getAddress(await reader.asset())).toMatch(/^0x/)
      expect(
        await reader.convertToAssets(await reader.convertToShares(10n ** 18n)),
      ).toBeLessThanOrEqual(10n ** 18n)
    })
  },
)
