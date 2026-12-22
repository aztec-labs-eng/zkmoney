import {
  EXECUTOR_PROJECT,
  VAULT_PROJECT,
  VAULT_ROLES,
  featureBridge,
  oxideManifestDeployments,
  pinnedOxideDeployment,
} from "@obsidion/core/oxide"
import type { ConversionKind, OxideBridge } from "@obsidion/core/oxide"
import type { Address } from "viem"
import type { SandboxFeature } from "../sandboxManifest.js"

export const MULTI_STEP_KEY = EXECUTOR_PROJECT

export const multiStepFeature = (
  contracts: Readonly<Record<string, Address>>,
  variables: Readonly<Record<string, string>>,
): SandboxFeature => ({
  project: EXECUTOR_PROJECT,
  bridges: {},
  contracts: { ...contracts },
  variables: { ...variables },
})

export const VAULT_CONVERSIONS = ["None", "Psm"] as const satisfies readonly ConversionKind[]
export type VaultConversion = (typeof VAULT_CONVERSIONS)[number]

export const vaultFeatureKey = (tag: string): string => `vault-${tag}`

export const vaultFeature = (params: {
  base: string
  held: string
  conversion: VaultConversion
}): SandboxFeature => ({
  project: VAULT_PROJECT,
  bridges: { [VAULT_ROLES.base]: params.base, [VAULT_ROLES.held]: params.held },
  contracts: {},
  variables: { conversion: params.conversion },
})

export function vaultBridges(
  manifest: unknown,
  tag: string,
  portal: string,
): { id: string; base: OxideBridge; held: OxideBridge } | undefined {
  const { deployment: pinned } = pinnedOxideDeployment(manifest, { portal })
  for (const deployment of [pinned, ...oxideManifestDeployments(manifest)]) {
    const id = `fea-${vaultFeatureKey(tag)}-${deployment.label}`
    const feature = deployment.features?.find((f) => f.id === id)
    const held = feature && featureBridge(deployment, feature, VAULT_ROLES.held)
    const base = feature && featureBridge(deployment, feature, VAULT_ROLES.base)
    if (held && base) return { id, base, held }
  }
  return undefined
}
