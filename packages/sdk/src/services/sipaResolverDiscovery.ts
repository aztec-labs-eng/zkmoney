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
import { Network } from "@obsidion/core/constants"
import type { SipaK1Point } from "./sipaStealth.js"

export interface SipaResolverRecord {
  /** The resolver's L1 record-owner EOA (the `resolverSignup` caller). */
  owner: Address
  /** The L2 account the resolver broadcasts SIPA notes from — the `registerSender` target. */
  l2Address: Hex
  /** The resolver's CCIP gateway URL template. */
  url: string
  depositPool: Address
  depositFeeStore: Address
  /** The resolver's stealth-derivation key — the ECDH counterparty a self-resolving
   * recipient derives against, not the recipient's own key. */
  resolverPublicKey: SipaK1Point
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
      const {
        l2Address,
        url,
        depositPool,
        depositFeeStore,
        stealthPublicKey: resolverPublicKey,
      } = await readResolver(publicClient, registry, owner)
      return { owner, l2Address, url, depositPool, depositFeeStore, resolverPublicKey }
    }),
  )
}

/**
 * The known Labs resolver-operator EOA on the CURRENT staging deployment, used ONLY
 * as the anti-squatter tie-break (`preferredOwner`) when selecting among
 * manifest-matched resolver records — `resolverSignup` is permissionless and the
 * owner key is the one record field a squatter cannot copy. It is NOT authoritative
 * and MUST NOT be recorded into `User.resolver` directly: resolver owners rotate on
 * oxide deployment rolls, and a stale owner baked into the user record makes every
 * subsequent resolve of that tag revert with `Registry__ResolverNotFound`. Staleness
 * HERE degrades gracefully (selection falls back to the manifest-matched record) but
 * silently forfeits the squatter defense — refresh this alongside the vendor pin on
 * each roll (`Registry.getResolvers()` on the live staging registry).
 */
export const PREFERRED_RESOLVER_OWNER: Address = "0xe959F1c4F84C55c10114f3FA46a8DcFB51ab8d30"

/**
 * Per-network anti-squatter policy for `selectManifestSipaResolver`, shared by
 * ALL resolver callers (signup, SIPA deposit discovery, and the ClaimFPC deploy that pins the
 * resolver key its users must derive against) so they can't drift — a deploy pinning one
 * resolver's key while clients derive against another rejects every proof.
 * Testnet/sandbox use the known staging operator as the `preferredOwner`
 * tie-break; the first mainnet build ships with NO known operator and instead
 * fails closed on multiple manifest-matching candidates rather than silently
 * first-matching. If oxide later designates a canonical mainnet resolver owner
 * it becomes a manifest/config value.
 */
export function resolverSelectionPolicy(network: Network): {
  preferredOwner?: Address
  failOnAmbiguousMatch: boolean
} {
  return network === Network.MAINNET
    ? { failOnAmbiguousMatch: true }
    : { preferredOwner: PREFERRED_RESOLVER_OWNER, failOnAmbiguousMatch: false }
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
