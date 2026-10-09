import type { Address } from "viem"
import {
  readClaimFpcIdentityCatalog,
  type ContractService,
  type ObsidionWallet,
} from "@obsidion/sdk"
import {
  createOxideL1Reader,
  retiredIdentityGenerations,
  type OxideIdentityDeps,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import {
  getOxideTuple,
  getRetiredRollupDeployments,
  l1PublicClient,
  requireTupleField,
} from "../../config/oxideTuple"

export async function loadOxideGenerations(
  wallet: ObsidionWallet,
  contractService: ContractService,
  config: WebWalletConfig,
): Promise<OxideIdentityDeps> {
  const [tuple, identity, bindings, retired] = await Promise.all([
    getOxideTuple(config),
    wallet.getNodeIdentity(),
    readClaimFpcIdentityCatalog(wallet, contractService),
    // Best-effort: a device that can't sign in on a retired rollup today loses nothing new if
    // this fetch fails — it just falls back to the current-rollup-only catalog, same as before.
    getRetiredRollupDeployments(config).catch(() => []),
  ])
  const rollupVersion = String(identity.rollupVersion)
  return {
    reader: createOxideL1Reader(l1PublicClient(config)),
    registry: requireTupleField(tuple, "registry") as Address,
    rollupVersion,
    admissibleRollupVersions: new Set([
      rollupVersion,
      ...retired.map((entry) => entry.rollupVersion),
    ]),
    catalog: [
      ...bindings.map((binding) => ({
        fpcAddress: binding.fpcAddress,
        accountFactory: binding.accountFactory as Address,
        namePortal: binding.namePortal as Address,
        rollupVersion,
      })),
      ...retiredIdentityGenerations(retired),
    ],
  }
}

export function generationFactories(generations: OxideIdentityDeps): Address[] {
  const seen = new Set<string>()
  return generations.catalog.flatMap((generation) => {
    const key = generation.accountFactory.toLowerCase()
    if (seen.has(key)) return []
    seen.add(key)
    return [generation.accountFactory]
  })
}
