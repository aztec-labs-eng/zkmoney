/**
 * The manifest features the sandbox writes for the executor rail, in the shapes
 * `@obsidion/core/oxide` reads: the deployment's one `multistep` feature, as oxide's deployer
 * publishes it, and a vault holding's `position` feature over its base's bridge and its own.
 */
import type { Address } from "viem"
import type { SandboxFeature } from "../sandboxManifest.js"

/** The feature key of oxide's `multistep` project: the feature is `fea-multistep-<label>`. */
export const MULTI_STEP_KEY = "multistep"

/** The executor and its adapters, under oxide's contract ids; `variables` are its externals. */
export const multiStepFeature = (
  contracts: Readonly<Record<string, Address>>,
  variables: Readonly<Record<string, string>>,
): SandboxFeature => ({
  project: MULTI_STEP_KEY,
  bridges: {},
  contracts: { ...contracts },
  variables: { ...variables },
})

/** How a move turns the base's token into the vault's asset and back. */
export const VAULT_CONVERSIONS = ["None"] as const
export type VaultConversion = (typeof VAULT_CONVERSIONS)[number]

/** The roles a vault feature binds its bridges in: its base's, and its shares'. */
export const VAULT_ROLES = { base: "main", held: "position" } as const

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
  project: "position",
  bridges: { [VAULT_ROLES.base]: params.base, [VAULT_ROLES.held]: params.held },
  contracts: {},
  variables: { conversion: params.conversion },
})
