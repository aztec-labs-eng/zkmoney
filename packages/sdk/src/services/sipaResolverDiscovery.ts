/**
 * SIPA resolver discovery — the L1 `Registry` reads that locate the Labs
 * resolver's L2 broadcast account. The env manifest does not carry that
 * address; the on-chain resolver record is the only source
 * (`Registry.getResolvers()` → `resolvers(owner).l2Address`). The caller
 * (wallet-mobile discovery setup) feeds `l2Address` to `pxe.registerSender`
 * so the PXE can discover the resolver's broadcast SIPA notes.
 *
 * Lives in sdk because these are contract reads; front-core never originates
 * a contract call.
 */

import type { Address, Hex, PublicClient } from "viem"
import { AccountRegistryAbi, readResolver } from "@oxide/l1-contracts"

export interface SipaResolverRecord {
  /** The resolver's L1 record-owner EOA (the `resolverSignup` caller). */
  owner: Address
  /** The L2 account the resolver broadcasts SIPA notes from — the `registerSender` target. */
  l2Address: Hex
  /** The resolver's CCIP gateway URL template. */
  url: string
  depositPool: Address
  depositFeeStore: Address
}

/** Read every registered resolver record off the Registry. */
export async function fetchSipaResolverRecords(
  publicClient: PublicClient,
  registry: Address,
): Promise<SipaResolverRecord[]> {
  const owners = (await publicClient.readContract({
    address: registry,
    abi: AccountRegistryAbi,
    functionName: "getResolvers",
  } as any)) as Address[]
  return Promise.all(
    owners.map(async (owner) => {
      const { l2Address, url, depositPool, depositFeeStore } = await readResolver(
        publicClient,
        registry,
        owner,
      )
      return { owner, l2Address, url, depositPool, depositFeeStore }
    }),
  )
}

/**
 * Pick the resolver whose record matches the manifest's pool + fee store (+
 * gateway URL when the manifest carries one) — i.e. the resolver publishing
 * for the CURRENT deployment. Resolver records survive deployment rolls, so
 * a multi-record array can contain stale entries pointing at retired pools;
 * selecting one of those would register a sender that never broadcasts for
 * deposits on the live pool. `resolverSignup` is permissionless, so a
 * squatter can also register manifest-matching values — callers that know
 * the operator's EOA pass it as `preferredOwner`, which wins over any other
 * candidate (a squatter can copy every record field except the owner key).
 * A caller with no known operator (e.g. the first mainnet build) sets
 * `failOnAmbiguousMatch` so multiple manifest-matching candidates fail closed
 * rather than silently first-matching a possible squatter.
 */
export function selectManifestSipaResolver(
  records: SipaResolverRecord[],
  manifest: {
    pool: string
    depositFeeStore: string
    resolverGatewayUrl?: string
    preferredOwner?: string
    failOnAmbiguousMatch?: boolean
  },
): SipaResolverRecord {
  const candidates = records.filter(
    (record) =>
      record.depositPool.toLowerCase() === manifest.pool.toLowerCase() &&
      record.depositFeeStore.toLowerCase() === manifest.depositFeeStore.toLowerCase() &&
      (!manifest.resolverGatewayUrl || record.url === manifest.resolverGatewayUrl),
  )
  if (candidates.length === 0) {
    throw new Error(
      `no resolver record matches the manifest pool ${manifest.pool} + fee store ` +
        `${manifest.depositFeeStore} (${records.length} registered resolver(s))`,
    )
  }
  const preferred =
    manifest.preferredOwner &&
    candidates.find(
      (record) => record.owner.toLowerCase() === manifest.preferredOwner!.toLowerCase(),
    )
  if (preferred) return preferred
  if (manifest.failOnAmbiguousMatch && candidates.length > 1) {
    throw new Error(
      `${candidates.length} resolver records match the manifest pool ${manifest.pool} + fee ` +
        `store ${manifest.depositFeeStore} and no preferred owner disambiguates them — refusing ` +
        `to first-match (anti-squatter fail-closed).`,
    )
  }
  return candidates[0]!
}
