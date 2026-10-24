import { MigrationExecutorAbi } from "@oxide/l1-contracts"
import { findMigrationFeature, type MigrationFeature } from "@oxide/l1-contracts/migration.js"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, PublicClient } from "viem"

export type { MigrationFeature }

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * The migration feature of `destination` that moves funds from `sourcePortal` into the destination's portal, checked
 * on chain. Undefined when the deployment lists none for that portal.
 */
export async function readMigrationFeature(
  client: Pick<PublicClient, "readContract">,
  destination: Pick<OxideEnvTuple, "portal" | "features">,
  sourcePortal: Address,
): Promise<MigrationFeature | undefined> {
  const feature = findMigrationFeature(
    Object.fromEntries((destination.features ?? []).map(({ id, ...rest }) => [id, rest])),
    sourcePortal,
  )
  if (!feature) return undefined
  const read = (
    functionName: "SOURCE_PORTAL" | "DESTINATION_PORTAL" | "SUBSIDY" | "PAYOUT_TOKEN",
  ) =>
    client.readContract({
      address: feature.executor,
      abi: MigrationExecutorAbi,
      functionName,
    }) as Promise<Address>
  const [source, target, subsidy, payoutToken] = await Promise.all([
    read("SOURCE_PORTAL"),
    read("DESTINATION_PORTAL"),
    read("SUBSIDY"),
    read("PAYOUT_TOKEN"),
  ])
  if (!same(source, sourcePortal) || !same(target, destination.portal))
    throw new Error(`Migration executor ${feature.executor} serves another pair of portals`)
  if (!same(subsidy, feature.subsidy) || !same(payoutToken, feature.payoutToken))
    throw new Error(`Migration executor ${feature.executor} pays through another subsidy`)
  return feature
}
