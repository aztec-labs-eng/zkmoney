import type { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface ClaimFpcPin {
  salt: string
  address: string
}

/** The pair oxide publishes on the pinned entry: the salt and the address its FPCFunder pays. */
export function requireClaimFpcPin(
  network: Network,
  tuple: Pick<OxideEnvTuple, "fpcBeneficiary" | "fpcBeneficiarySalt">,
): ClaimFpcPin {
  if (!tuple.fpcBeneficiary || !tuple.fpcBeneficiarySalt) {
    throw new Error(
      `the ${network} oxide manifest entry carries no (fpcBeneficiary, fpcBeneficiarySalt) pair — ` +
        "the deploy cannot place ClaimFPC where the funder pays",
    )
  }
  return { salt: tuple.fpcBeneficiarySalt, address: tuple.fpcBeneficiary }
}

/** The counterfactual rederived from the salt must be the address the funder pays. */
export function assertClaimFpcPin(
  network: Network,
  pin: ClaimFpcPin,
  counterfactual: string,
): void {
  if (counterfactual.toLowerCase() !== pin.address.toLowerCase()) {
    throw new Error(
      `ClaimFPC counterfactual ${counterfactual} diverges from the ${network} address ` +
        `${pin.address} (oxide manifest, salt ${pin.salt})`,
    )
  }
}
