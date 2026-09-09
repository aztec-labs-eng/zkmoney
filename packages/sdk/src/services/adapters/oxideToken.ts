/**
 * Per-interface call shapes for OxideToken, used by the retired lanes. Callers select by the
 * interface id a resolution carries and never branch on version themselves. `v1` is the shape
 * this build's own wrapper speaks; a later interface adds an entry with its own encoding.
 */
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import type { OxideTokenContract } from "@obsidion/contracts"

export interface OxideTokenAdapter {
  /** Private balance of `owner`, simulated as `owner`. */
  balanceOf(token: OxideTokenContract, owner: AztecAddress): Promise<bigint>
}

export const OXIDE_TOKEN_ADAPTERS: Readonly<Record<string, OxideTokenAdapter>> = {
  "oxide-token-v1": {
    balanceOf: async (token, owner) => {
      const { result } = await token.methods.balance_of(owner).simulate({ from: owner })
      return BigInt(result.toString())
    },
  },
}

export function oxideTokenAdapter(interfaceId: string): OxideTokenAdapter {
  const adapter = OXIDE_TOKEN_ADAPTERS[interfaceId]
  if (!adapter) throw new Error(`no OxideToken adapter for interface ${interfaceId}`)
  return adapter
}
