import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import { Network } from "@obsidion/core/types"
import { isAddress, zeroAddress, type Address } from "viem"

export interface SavingsConfig {
  profile: OxideEnvProfile
  factory?: Address
}

/** An absent Savings pin leaves Main usable. Nothing selects the newest manifest entry. */
export function savingsConfigFromProfile(
  main: OxideEnvProfile,
  asset?: { portal: string; manifestUrl?: string; expectedGitSha?: string },
  factory?: string,
): SavingsConfig | undefined {
  if (!asset) return undefined
  if (!isAddress(asset.portal) || asset.portal.toLowerCase() === zeroAddress)
    throw new Error("Savings profile has an invalid portal")
  if (asset.portal.toLowerCase() === main.portal.toLowerCase())
    throw new Error("Main and Savings must select different portals")
  if (factory && (!isAddress(factory) || factory.toLowerCase() === zeroAddress))
    throw new Error("Savings profile has an invalid escrow factory")
  return {
    profile: {
      manifestUrl: asset.manifestUrl ?? main.manifestUrl,
      portal: asset.portal,
      expectedGitSha: asset.expectedGitSha,
    },
    factory: factory as Address | undefined,
  }
}

/** Experimental live wiring is explicitly enabled and cannot share the mock's build. */
export function resolveSavingsLive(
  env: Record<string, string | undefined>,
  network: Network,
): boolean {
  if (env.VITE_SAVINGS_LIVE !== "true") return false
  if (network !== Network.TESTNET) throw new Error("VITE_SAVINGS_LIVE is only supported on testnet")
  if (env.VITE_EARN_MOCK_RAIL === "true")
    throw new Error("Choose either VITE_SAVINGS_LIVE or VITE_EARN_MOCK_RAIL")
  return true
}

export function validateSavingsDeployments(
  main: OxideEnvTuple,
  savings: OxideEnvTuple,
  chainId: number,
  rollupVersion: string,
  configuredFactory?: Address,
): Address {
  for (const tuple of [main, savings]) {
    if (tuple.chainId !== String(chainId) || tuple.rollupVersion !== rollupVersion)
      throw new Error("Savings deployment does not match the wallet's chain and rollup")
  }
  if (
    main.portal.toLowerCase() === savings.portal.toLowerCase() ||
    main.l2Token.toLowerCase() === savings.l2Token.toLowerCase()
  )
    throw new Error("Main and Savings must be distinct deployments")
  const factories = [configuredFactory, main.skyEscrowFactory, savings.skyEscrowFactory].filter(
    (value): value is string => value !== undefined,
  )
  if (!factories.length) throw new Error("Savings escrow factory is missing")
  if (factories.some((value) => !isAddress(value) || value.toLowerCase() === zeroAddress))
    throw new Error("Savings escrow factory is invalid")
  if (new Set(factories.map((value) => value.toLowerCase())).size !== 1)
    throw new Error("Savings profile and manifests disagree on the escrow factory")
  return factories[0] as Address
}
