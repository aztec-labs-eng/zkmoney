/**
 * The manifest features the sandbox writes for the executor rail, in the shapes
 * `@obsidion/core/oxide` reads: the deployment's one `multistep` feature, as oxide's deployer
 * publishes it, and a vault holding's feature over its base's bridge and its own.
 */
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

/** The feature key of oxide's `multistep` project: the feature is `fea-multistep-<label>`. */
export const MULTI_STEP_KEY = EXECUTOR_PROJECT

/** The executor and its adapters, under oxide's contract ids; `variables` are its externals. */
export const multiStepFeature = (
  contracts: Readonly<Record<string, Address>>,
  variables: Readonly<Record<string, string>>,
): SandboxFeature => ({
  project: EXECUTOR_PROJECT,
  bridges: {},
  contracts: { ...contracts },
  variables: { ...variables },
})

/**
 * The conversions the sandbox deploys a vault with: `None` for a vault of Main's token, `Psm` for a
 * USDC vault on a mainnet fork.
 */
export const VAULT_CONVERSIONS = ["None", "Psm"] as const satisfies readonly ConversionKind[]
export type VaultConversion = (typeof VAULT_CONVERSIONS)[number]

/**
 * The conversions the sandbox deploys a spot asset with: `DaiUsds` for Sky's USDS, `UniswapV3` for
 * a mainnet token on a fork.
 */
export const SPOT_CONVERSIONS = [
  "DaiUsds",
  "UniswapV3",
] as const satisfies readonly ConversionKind[]
export type SpotConversion = (typeof SPOT_CONVERSIONS)[number]

/** The key of the spot asset tagged `tag` in the sandbox profile's words, which hold on any label. */
export const investWordsKey = (tag: string): string => `invest-${tag}`

/** The profile's id of the spot asset tagged `tag` on the deployment labeled `label`. */
export const investId = (tag: string, label: string): string => `${investWordsKey(tag)}-${label}`

/** The feature key of the vault holding tagged `tag`: the feature is `fea-vault-<tag>-<label>`. */
export const vaultFeatureKey = (tag: string): string => `vault-${tag}`

/** A vault holding: shares of the `held` bridge's token, moved to and from the `base` bridge. */
export const vaultFeature = (params: {
  /** The base bridge's row key. */
  base: string
  /** The vault share's row key. */
  held: string
  conversion: VaultConversion
}): SandboxFeature => ({
  project: VAULT_PROJECT,
  bridges: { [VAULT_ROLES.base]: params.base, [VAULT_ROLES.held]: params.held },
  contracts: {},
  variables: { conversion: params.conversion },
})

/**
 * The feature id and bridges of the vault tagged `tag`: on the deployment `portal` pins, else on
 * the first other one with it, as a portal roll leaves the vaults on the deployment it retires.
 */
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
