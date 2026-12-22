import type { OxideDeployment } from "@obsidion/core/oxide"
import {
  findMigrationFeature,
  type DeploymentFeature,
  type MigrationFeature,
} from "@obsidion/l1-contracts/migration.js"
import type { Address } from "viem"

export type { MigrationFeature }

export function migrationFeatureFor(
  deployment: Pick<OxideDeployment, "features">,
  sourcePortal: Address,
): MigrationFeature | undefined {
  const features: Record<string, DeploymentFeature> = Object.fromEntries(
    (deployment.features ?? []).map((feature) => [
      feature.id,
      {
        project: feature.project,
        bridges: { ...feature.bridges },
        contracts: { ...feature.contracts },
        variables: { ...feature.variables },
      },
    ]),
  )
  return findMigrationFeature(features, sourcePortal)
}
