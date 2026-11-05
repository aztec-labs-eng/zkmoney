/** The sandbox's yield holdings, from the holding and `multi_step` features of the manifest it serves. */
import { createPublicClient, erc20Abi, http } from "viem"
import type { Address } from "viem"
import { foundry } from "viem/chains"
import {
  holdingFeatures,
  multiStepFeature,
  oxideManifestEntries,
  pinnedOxideDeployment,
} from "@obsidion/core/oxide"
import type { YieldFeature } from "@obsidion/core/oxide"
import { CONVERSION_ADAPTERS } from "../../../src/oxide/holdings/conversions/index.js"
import { readHoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import { TERMS_ADAPTERS } from "../../../src/oxide/holdings/terms/index.js"

export async function sandboxYieldHoldings() {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Sandbox manifest ${url}: HTTP ${response.status}`)
  const manifest = await response.json()
  const entries = oxideManifestEntries(manifest) as { portal: string }[]
  const { deployment } = pinnedOxideDeployment(manifest, {
    portal: process.env.OXIDE_PORTAL ?? entries.at(-1)!.portal,
  })
  const { executor: feature, rejected } = multiStepFeature(deployment)
  const holdings = holdingFeatures(deployment).holdings.filter(
    (p): p is YieldFeature => p.kind === "yield",
  )
  if (!feature || !holdings.length) {
    const why = JSON.stringify(rejected)
    throw new Error(`The sandbox lists no usable multi_step feature or yield holding: ${why}`)
  }
  const client = createPublicClient({
    chain: foundry,
    transport: http(process.env.L1_RPC_URL ?? "http://localhost:8545"),
  })
  return { feature, holdings, client, chainId: BigInt(await client.getChainId()) }
}

/** A yield holding of the sandbox (its first by default), with its route. */
export async function liveMoveSandbox(featureId?: string) {
  const { feature, holdings, client, chainId } = await sandboxYieldHoldings()
  const holding = featureId ? holdings.find((p) => p.id === featureId) : holdings[0]
  if (!holding) throw new Error(`The sandbox lists no yield holding ${featureId}`)
  const route = await readHoldingRoute(
    client,
    { conversions: CONVERSION_ADAPTERS, terms: TERMS_ADAPTERS },
    { chainId, executor: feature, holding },
  )
  const balance = (token: Address, holder: Address) =>
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [holder],
    })
  return { base: holding.base.tuple, held: holding.held.tuple, feature, route, client, balance }
}
