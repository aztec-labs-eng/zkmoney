/**
 * The manifest features the sandbox writes for the executor rail, in the shapes
 * `@obsidion/core/oxide` reads: the deployment's one `multistep` feature, as oxide's deployer
 * publishes it, and a vault holding's feature over its base's bridge and its own.
 */
import { EXECUTOR_PROJECT, VAULT_PROJECT, VAULT_ROLES } from "@obsidion/core/oxide"
import type { ConversionKind } from "@obsidion/core/oxide"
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

/** The conversions the sandbox deploys a vault with. */
export const VAULT_CONVERSIONS = ["None"] as const satisfies readonly ConversionKind[]
export type VaultConversion = (typeof VAULT_CONVERSIONS)[number]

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
