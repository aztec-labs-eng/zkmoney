/**
 * Where the ClaimFPC counterfactual comes from. The address is what oxide's FPCFunder deposits to,
 * so deploying anywhere else funds nothing. Oxide derives it from a seeded salt at its L1 deploy and
 * publishes both in its manifest; that pair is the source of truth. `CLAIM_FPC_ADDRESS_PINS` is the
 * fallback for manifests that predate the pair (and the hand-shared flow it replaces).
 */
import { CLAIM_FPC_ADDRESS_PINS, Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface ClaimFpcPin {
  salt: string
  address: string
  source: "oxide-manifest" | "CLAIM_FPC_ADDRESS_PINS"
}

export function resolveClaimFpcPin(
  network: Network,
  tuple: Pick<OxideEnvTuple, "fpcBeneficiary" | "fpcBeneficiarySalt">,
): ClaimFpcPin {
  if (tuple.fpcBeneficiary && tuple.fpcBeneficiarySalt) {
    return {
      salt: tuple.fpcBeneficiarySalt,
      address: tuple.fpcBeneficiary,
      source: "oxide-manifest",
    }
  }
  const pin = CLAIM_FPC_ADDRESS_PINS[network]
  if (!pin) {
    throw new Error(
      `no ClaimFPC salt for ${network} — the oxide manifest carries no fpcBeneficiarySalt and ` +
        `CLAIM_FPC_ADDRESS_PINS has no entry`,
    )
  }
  // A silent fallback would deploy against a stale constant on a manifest read that came back empty.
  console.warn(
    `ClaimFPC: ${network} manifest carries no (fpcBeneficiary, fpcBeneficiarySalt) pair — falling back to ` +
      `CLAIM_FPC_ADDRESS_PINS salt ${pin.salt} at ${pin.address}. Expected only on manifests predating the pair.`,
  )
  return { salt: pin.salt, address: pin.address, source: "CLAIM_FPC_ADDRESS_PINS" }
}
