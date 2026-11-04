/** The sandbox's vault positions, from the position and `multi_step` features of the manifest it serves. */
import { createPublicClient, erc20Abi, http, type Address } from "viem"
import { foundry } from "viem/chains"
import {
  multiStepFeature,
  oxideManifestEntries,
  pinnedOxideDeployment,
  positionFeatures,
} from "@obsidion/core/oxide"
import { VAULT_CONVERSIONS } from "../../../src/oxide/positions/conversions/index.js"
import { bindVaultConversion } from "../../../src/oxide/positions/vaultConversion.js"
import { readVaultRouteDeployment } from "../../../src/oxide/positions/vaultDeployment.js"

export async function sandboxVaultPositions() {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Sandbox manifest ${url}: HTTP ${response.status}`)
  const manifest = await response.json()
  const entries = oxideManifestEntries(manifest) as { portal: string }[]
  const { deployment } = pinnedOxideDeployment(manifest, {
    portal: process.env.OXIDE_PORTAL ?? entries.at(-1)!.portal,
  })
  const { executor: feature, rejected } = multiStepFeature(deployment)
  const positions = positionFeatures(deployment).positions.filter((p) => p.kind === "vault")
  if (!feature || !positions.length) {
    const why = JSON.stringify(rejected)
    throw new Error(`The sandbox lists no usable multi_step feature or vault position: ${why}`)
  }
  const client = createPublicClient({
    chain: foundry,
    transport: http(process.env.L1_RPC_URL ?? "http://localhost:8545"),
  })
  return { feature, positions, client, chainId: BigInt(await client.getChainId()) }
}

/** A vault position of the sandbox (its first by default), with its route and conversion. */
export async function liveVaultSandbox(featureId?: string) {
  const { feature, positions, client, chainId } = await sandboxVaultPositions()
  const position = featureId ? positions.find((p) => p.id === featureId) : positions[0]
  if (!position) throw new Error(`The sandbox lists no vault position ${featureId}`)
  const [route, conversion] = await Promise.all([
    readVaultRouteDeployment(client, { chainId, executor: feature, position }),
    bindVaultConversion(VAULT_CONVERSIONS, client, { chainId, feature, position }),
  ])
  const balance = (token: Address, holder: Address) =>
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [holder],
    })
  return {
    main: position.main.tuple,
    position: position.position.tuple,
    feature,
    route,
    conversion,
    client,
    balance,
  }
}
