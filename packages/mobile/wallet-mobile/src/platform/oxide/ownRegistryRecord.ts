/**
 * Shared own-account Registry read: master secret → bootstrap EOA → account factory
 * (registry-sourced on mainnet, via `resolveOxideAccountFactory`) → predicted 4337
 * account → `Registry.getUser`. One assembly for every consumer that needs "this
 * wallet's own Registry record" — migration detection's on-chain fallback, the
 * launch-time legacy reset, the migration's record update — so the derivation
 * cannot drift between copies.
 *
 * Module-level caches, shared across consumers: the predicted account forever
 * (deterministic CREATE2), the user record with a TTL just under detection's 60s
 * poll. Failures are never cached — a transient error always gets a fresh attempt.
 */
import type { Address, PublicClient } from "viem"
import { getUser } from "@oxide/l1-contracts"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Network } from "@obsidion/sdk"
import { ContractService } from "@obsidion/sdk"
import { deriveBootstrapKey, type FieldLike } from "./oxideAccountKeys"
import { createOxideL1Reader, resolveOxideAccountFactory } from "./oxideRegistrationDeps"

const ZERO_NAMEHASH = "0x" + "00".repeat(32)
const USER_TTL_MS = 50_000

export interface OwnRegistryUser {
  nameHash: string
  l2Address: string
  rollupVersion: bigint
}

export interface OwnRegistryRecordDeps {
  network: Network
  tuple: OxideEnvTuple
  client: PublicClient
  getSecretKey: () => Promise<FieldLike | undefined>
  // Injectable seams (defaulted for production; overridden in tests).
  predictAccount?: (factory: Address, bootstrap: Address) => Promise<Address>
  readUser?: (registry: Address, account: Address) => Promise<OwnRegistryUser | null>
  getRegistryL1Addresses?: () => Promise<{ factory: string }>
  now?: () => number
}

// Never busted in production: safe only because logout (resetApp) always ends in
// a full process reload. An in-process account switcher must call
// bustOwnRegistryRecordCaches or stale cross-account rows survive the switch.
const accountCache = new Map<string, Address>()
const userCache = new Map<string, { at: number; user: OwnRegistryUser | null }>()

// Contract addresses already differ per network, but a same-address deploy on a
// different chain must not share a cache row — scope every key by chain id.
const chainScope = (client: PublicClient): string => String(client.chain?.id ?? "unknown")

export function bustOwnRegistryRecordCaches(): void {
  accountCache.clear()
  userCache.clear()
}

/** The wallet's own L1 4337 account, predicted from the master secret. */
export async function resolveOwnOxideAccount(deps: OwnRegistryRecordDeps): Promise<Address> {
  const masterSecret = await deps.getSecretKey()
  if (!masterSecret) throw new Error("own registry record: master secret unavailable")
  const bootstrap = deriveBootstrapKey(masterSecret)
  const factory = await resolveOxideAccountFactory({
    network: deps.network,
    tuple: deps.tuple,
    getRegistryL1Addresses:
      deps.getRegistryL1Addresses ?? (() => ContractService.getInstance().getRegistryL1Addresses()),
  })
  const key = `${chainScope(deps.client)}:${factory.toLowerCase()}:${bootstrap.address.toLowerCase()}`
  const cached = accountCache.get(key)
  if (cached) return cached
  const predict =
    deps.predictAccount ??
    ((f: Address, b: Address) => createOxideL1Reader(deps.client).predictAccountAddress(f, b))
  const account = await predict(factory, bootstrap.address as Address)
  accountCache.set(key, account)
  return account
}

/** The own account's Registry User record; `user` is null when unregistered. */
export async function readOwnRegistryUser(
  deps: OwnRegistryRecordDeps,
): Promise<{ account: Address; user: OwnRegistryUser | null }> {
  if (!deps.tuple.registry) throw new Error("own registry record: oxide manifest lacks registry")
  const registry = deps.tuple.registry as Address
  const account = await resolveOwnOxideAccount(deps)
  const key = `${chainScope(deps.client)}:${registry.toLowerCase()}:${account.toLowerCase()}`
  const now = deps.now ?? Date.now
  const hit = userCache.get(key)
  if (hit && now() - hit.at < USER_TTL_MS) return { account, user: hit.user }
  const read = deps.readUser ?? defaultReadUser(deps.client)
  const user = await read(registry, account)
  userCache.set(key, { at: now(), user })
  return { account, user }
}

function defaultReadUser(client: PublicClient) {
  return async (registry: Address, account: Address): Promise<OwnRegistryUser | null> => {
    // Same two-viem boundary cast as the other oxide read seams.
    const user = await getUser(client as unknown as Parameters<typeof getUser>[0], registry, account)
    if (!user || String(user.nameHash) === ZERO_NAMEHASH) return null
    return {
      nameHash: String(user.nameHash),
      l2Address: String(user.l2Address),
      rollupVersion: BigInt(user.rollupVersion),
    }
  }
}
