/** The sandbox's first vault position, from the position and `multi_step` features of the manifest it serves. */
import { createPublicClient, erc20Abi, http, type Address } from "viem"
import { foundry } from "viem/chains"
import {
  multiStepFeature,
  oxideManifestEntries,
  pinnedOxideDeployment,
  positionFeatures,
} from "@obsidion/core/oxide"
import { readVaultRouteDeployment } from "../../../src/oxide/positions/vaultDeployment.js"

export async function liveVaultSandbox() {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Sandbox manifest ${url}: HTTP ${response.status}`)
  const manifest = await response.json()
  const entries = oxideManifestEntries(manifest) as { portal: string }[]
  const { deployment } = pinnedOxideDeployment(manifest, {
    portal: process.env.OXIDE_PORTAL ?? entries.at(-1)!.portal,
  })
  const { executor: feature, rejected } = multiStepFeature(deployment)
  const position = positionFeatures(deployment).positions.find((p) => p.kind === "vault")
  if (!feature || !position) {
    const why = JSON.stringify(rejected)
    throw new Error(`The sandbox lists no usable multi_step feature or vault position: ${why}`)
  }
  const client = createPublicClient({
    chain: foundry,
    transport: http(process.env.L1_RPC_URL ?? "http://localhost:8545"),
  })
  const route = await readVaultRouteDeployment(client, {
    chainId: BigInt(await client.getChainId()),
    executor: feature,
    position,
  })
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
    client,
    balance,
  }
}
