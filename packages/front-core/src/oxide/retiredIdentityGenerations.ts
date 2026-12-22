import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { IdentityGeneration } from "./oxideIdentityGeneration"

function syntheticFpcAddress(tuple: OxideEnvTuple): string {
  return `0x${tuple.portal.replace(/^0x/i, "").padStart(64, "0")}`
}

export function retiredIdentityGenerations(
  retired: readonly OxideEnvTuple[],
): IdentityGeneration[] {
  return retired.flatMap((tuple) => {
    if (!tuple.accountFactory || !tuple.namePortal) return []
    return [
      {
        fpcAddress: syntheticFpcAddress(tuple),
        accountFactory: tuple.accountFactory as Address,
        namePortal: tuple.namePortal as Address,
        rollupVersion: tuple.rollupVersion,
      },
    ]
  })
}
