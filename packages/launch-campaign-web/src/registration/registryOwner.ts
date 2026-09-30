/**
 * Whether a tag is registered to the signed-in user, read from the chain: the Registry's
 * `ownerOf(nameHash)` is non-zero once a registration deposit has swept, and it is this user's
 * account only when it equals the one the campaign predicts for their key. A lapsed hold leaves the
 * handle on the user while another key registers the tag. The chain is reached the way the wallet
 * reaches it: `VITE_CONFIG_PROFILE_URL` names the config profile the wallet boots from, whose live
 * version holds the L1 RPC and the oxide manifest pin, and the manifest's pinned entry names the
 * Registry. The profile and manifest are fetched once per page. Asks for a tag share an owner read
 * only while it is in flight, since the tag can register at any moment while the page is open.
 */

import { fetchConfigProfile, resolveVersion } from "@obsidion/config-client"
import type { Network } from "@obsidion/core/constants"
import { loadOxideManifestTuple } from "@obsidion/core/oxide"
import {
  createPublicClient,
  http,
  isAddress,
  isAddressEqual,
  parseAbi,
  zeroAddress,
  type Address,
} from "viem"
import { composeWireNameHash } from "./campaignKeys"
import { ensDomain } from "./handoff"

/** `registered`: the Registry names the signed-in user's own account; `taken`: another account. */
export type TagRegistration = "registered" | "taken" | "unregistered" | "unknown"

const OWNER_ABI = parseAbi(["function ownerOf(bytes32 nameHash) view returns (address)"])

type RegistryChain = { rpcUrl: string; registry: Address }

let chain: { profileUrl: string; value: Promise<RegistryChain> } | undefined
const ownerReads = new Map<string, Promise<Address | undefined>>()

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

async function readOwner(handle: string, profileUrl: string): Promise<Address | undefined> {
  try {
    const { rpcUrl, registry } = await registryChain(profileUrl)
    return await createPublicClient({
      transport: http(rpcUrl, { timeout: 10_000 }),
    }).readContract({
      address: registry,
      abi: OWNER_ABI,
      functionName: "ownerOf",
      args: [composeWireNameHash(handle, ensDomain())],
    })
  } catch (err) {
    console.warn("[registryOwner] registration read failed", err)
    return undefined
  }
}

function sharedOwnerRead(handle: string, profileUrl: string): Promise<Address | undefined> {
  const key = `${profileUrl}|${handle}`
  let read = ownerReads.get(key)
  if (!read) {
    read = readOwner(handle, profileUrl).finally(() => ownerReads.delete(key))
    ownerReads.set(key, read)
  }
  return read
}

/** The account the session's tag registers to, when the session holds `handle`. */
async function sessionAccount(handle: string): Promise<Address | undefined> {
  try {
    const res = await fetch("/api/registration/owner", { headers: { accept: "application/json" } })
    if (!res.ok) return undefined
    const { handle: held, account } = (await res.json()) as { handle?: unknown; account?: unknown }
    return held === handle && typeof account === "string" && isAddress(account)
      ? account
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Where the signed-in user's `handle` stands on the Registry. `unknown` when a read fails or the
 * owner cannot be matched to this session. Throws without a profile URL: that is a broken build,
 * and read as `unknown` it looks like an unregistered tag.
 */
export async function readTagRegistration(
  handle: string,
  profileUrl: string | undefined = import.meta.env.VITE_CONFIG_PROFILE_URL || undefined,
): Promise<TagRegistration> {
  if (!profileUrl)
    throw new Error("VITE_CONFIG_PROFILE_URL is not set: registered tags cannot be read")
  const owner = await sharedOwnerRead(handle, profileUrl)
  if (!owner) return "unknown"
  if (isAddressEqual(owner, zeroAddress)) return "unregistered"
  const account = await sessionAccount(handle)
  if (!account) return "unknown"
  return isAddressEqual(owner, account) ? "registered" : "taken"
}

export function __resetRegistryOwnerForTests(): void {
  chain = undefined
  ownerReads.clear()
}
