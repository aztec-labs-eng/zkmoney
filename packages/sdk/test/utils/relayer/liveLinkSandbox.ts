/** The sandbox's fee token bridge and its link SIPA factory, from the manifest it serves, with an L1 reader. */
import { createPublicClient, erc20Abi, http, type Address } from "viem"
import { foundry } from "viem/chains"
import { extractPinnedOxideEnvTuple, oxideManifestEntries } from "@obsidion/core/oxide"

export async function liveLinkSandbox() {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Sandbox manifest ${url}: HTTP ${response.status}`)
  const manifest = await response.json()
  const portal =
    process.env.OXIDE_PORTAL ?? (oxideManifestEntries(manifest).at(-1)?.portal as string)
  const { tuple } = extractPinnedOxideEnvTuple(manifest, { portal })
  if (!tuple.linkSipaFactory)
    throw new Error(
      "The sandbox manifest has no link SIPA factory; bring the sandbox up from this branch",
    )
  if (!tuple.l2Broadcaster) throw new Error("Sandbox manifest has no L2 broadcaster")
  const client = createPublicClient({
    chain: foundry,
    transport: http(process.env.L1_RPC_URL ?? "http://localhost:8545"),
  })
  const balance = (holder: Address) =>
    client.readContract({
      address: tuple.token as Address,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [holder],
    })
  return { tuple, factory: tuple.linkSipaFactory as Address, client, balance }
}
