/**
 * Whether a tag is registered, read from the chain: the Registry's `ownerOf(nameHash)` is non-zero
 * once the wallet's registration deposit has swept. The chain is reached the way the wallet reaches
 * it: `VITE_CONFIG_PROFILE_URL` names the config profile the wallet boots from, whose live version
 * holds the L1 RPC and the oxide manifest pin, and the manifest's pinned entry names the Registry.
 * The profile and manifest are fetched once per page; the owner read is remembered per tag, except
 * a failed read, which the next ask retries.
 */

import { fetchConfigProfile, resolveVersion } from "@obsidion/config-client"
import type { Network } from "@obsidion/core/constants"
import { loadOxideManifestTuple } from "@obsidion/core/oxide"
import { createPublicClient, http, isAddressEqual, parseAbi, zeroAddress, type Address } from "viem"
import { composeWireNameHash } from "./campaignKeys"
import { ensDomain } from "./handoff"

export type TagRegistration = "registered" | "unregistered" | "unknown"

const OWNER_ABI = parseAbi(["function ownerOf(bytes32 nameHash) view returns (address)"])

type RegistryChain = { rpcUrl: string; registry: Address }

let chain: { profileUrl: string; value: Promise<RegistryChain> } | undefined
const answers = new Map<string, Promise<TagRegistration>>()

function registryChain(profileUrl: string): Promise<RegistryChain> {
  if (chain?.profileUrl !== profileUrl) {
    const value = (async () => {
      const profile = await fetchConfigProfile(profileUrl)
      const { version } = resolveVersion(profile)
      const tuple = await loadOxideManifestTuple({
        ...version.oxide,
        network: profile.network as Network,
      })
      if (!tuple.registry) throw new Error("oxide manifest: the pinned entry names no nameRegistry")
      return { rpcUrl: version.l1RpcUrl, registry: tuple.registry as Address }
    })()
    chain = { profileUrl, value }
    value.catch(() => {
      if (chain?.value === value) chain = undefined
    })
  }
  return chain.value
}

async function readOwner(handle: string, profileUrl: string): Promise<TagRegistration> {
  try {
    const { rpcUrl, registry } = await registryChain(profileUrl)
    const owner = await createPublicClient({
      transport: http(rpcUrl, { timeout: 10_000 }),
    }).readContract({
      address: registry,
      abi: OWNER_ABI,
      functionName: "ownerOf",
      args: [composeWireNameHash(handle, ensDomain())],
    })
    return isAddressEqual(owner, zeroAddress) ? "unregistered" : "registered"
  } catch (err) {
    console.warn("[registryOwner] registration read failed", err)
    return "unknown"
  }
}

/** Where `handle` stands on the Registry. `unknown` without a profile URL or when a read fails. */
export function readTagRegistration(
  handle: string,
  profileUrl: string | undefined = import.meta.env.VITE_CONFIG_PROFILE_URL || undefined,
): Promise<TagRegistration> {
  if (!profileUrl) return Promise.resolve("unknown")
  const key = `${profileUrl}|${handle}`
  let answer = answers.get(key)
  if (!answer) {
    answer = readOwner(handle, profileUrl).then((state) => {
      if (state === "unknown") answers.delete(key)
      return state
    })
    answers.set(key, answer)
  }
  return answer
}

export function __resetRegistryOwnerForTests(): void {
  chain = undefined
  answers.clear()
}
