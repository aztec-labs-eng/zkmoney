import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
  OxideTokenContract,
  type ContractService,
} from "@obsidion/contracts"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { RAIL_MIGRATION, RAIL_REGISTERED } from "../../feePaymentMethod/claimFpc/rails.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { loadClaimFpcRail, registerSponsorFpc } from "../claimFpc/claimSponsor.js"
import type { UpgradeRailContext } from "./metadataMigration.js"

/** Bind both rails and the token to one destination deployment before any signing. */
export async function metadataMigrationContext(
  wallet: ObsidionWallet,
  contracts: ContractService,
  tuple: OxideEnvTuple,
  user: AztecAddress,
) {
  const rail = async (
    name: string,
    gate: "migration" | "registration",
  ): Promise<UpgradeRailContext> => {
    const { rail, config, fpcAddress } = await loadClaimFpcRail(contracts, name)
    if (!fpcAddress || rail.gate !== gate)
      throw new Error(`Destination ${name} sponsorship is unavailable`)
    const fpcArtifact = await contracts.getArtifactForContract(
      DEFAULT_CONTRACTS.claimFpc,
      fpcAddress,
    )
    await registerSponsorFpc(wallet, { fpcAddress, fpcArtifact, config })
    return { ...rail, fpcAddress, fpcArtifact, config, user }
  }
  const migration = await rail(RAIL_MIGRATION, "migration")
  const registered = await rail(RAIL_REGISTERED, "registration")
  const tokenAddress = AztecAddress.fromStringUnsafe(tuple.l2Token)
  const tokenArtifact = await contracts.getArtifactForContract(
    DEFAULT_CONTRACTS.oxideToken,
    tokenAddress,
  )
  await ensureContractRegisteredInPXE(
    wallet.pxe,
    wallet.node,
    tokenAddress,
    async () => tokenArtifact,
  )
  return {
    migration,
    registered,
    token: OxideTokenContract.at(tokenAddress, tokenArtifact, wallet),
  }
}
