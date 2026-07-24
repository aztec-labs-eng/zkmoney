/**
 * Wiring helpers that assemble the real collaborators `runOxideRegistration`
 * consumes: the a1 environment from the resolved OxideEnvTuple, and the L1 reads
 * backed by a viem PublicClient + @oxide/l1-contracts.
 */

import type { Address, PublicClient } from "viem"
import {
  type R1PublicKeyArg,
  getAccountNonce,
  getAuthKeys,
  getUserOpHash,
  predictAccountAddress,
  readUserAddress,
} from "@oxide/l1-contracts"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { requireNonZeroL1Address } from "@obsidion/core/oxide"
import { AccountStorage } from "@obsidion/front-core"
import { Network, fetchSipaResolverRecords, selectManifestSipaResolver } from "@obsidion/sdk"

import { NETWORK } from "../../config"
import type { OxideL1Reader, OxideRegistrationEnv } from "./oxideRegistration"
import { pubkeyToR1KeyArg } from "./oxideWebAuthn"
import { logger } from "@/utils/logger"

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
 * BOTH resolver callers (signup + SIPA deposit discovery) so they can't drift.
 * Testnet/sandbox use the known staging operator as the `preferredOwner`
 * tie-break; the first mainnet build ships with NO known operator and instead
 * fails closed on multiple manifest-matching candidates rather than silently
 * first-matching. If oxide later designates a canonical mainnet resolver owner
 * it becomes a manifest/config value.
 */
export const RESOLVER_SELECTION_POLICY: { preferredOwner?: Address; failOnAmbiguousMatch: boolean } =
  NETWORK === Network.MAINNET
    ? { failOnAmbiguousMatch: true }
    : { preferredOwner: PREFERRED_RESOLVER_OWNER, failOnAmbiguousMatch: false }

/**
 * The resolver owner to record into `User.resolver` at signup, read from the live
 * Registry: `getResolvers()` → the record matching the manifest's pool + fee store
 * (+ gateway URL), preferring the known operator EOA among matches. Same selection
 * the SIPA discovery path uses, so signup and discovery always agree on the
 * resolver.
 */
export async function fetchSignupResolver(
  publicClient: PublicClient,
  tuple: OxideEnvTuple,
): Promise<Address> {
  const { registry, pool, depositFeeStore } = tuple
  logger.log("[OxideRegistration] fetchSignupResolver", {
    registry,
    pool,
    depositFeeStore,
    resolverGatewayUrl: tuple.resolverGatewayUrl,
  })
  if (!registry || !pool || !depositFeeStore) {
    throw new Error(
      "oxide manifest lacks the resolver-selection surface (registry / pool / depositFeeStore) — " +
        "signup needs it to record a live resolver",
    )
  }
  // sdk reads are typed against @aztec/viem; the app's plain-viem client is
  // runtime-identical but nominally distinct to tsc — bridge at the call boundary.
  const records = await fetchSipaResolverRecords(
    publicClient as unknown as Parameters<typeof fetchSipaResolverRecords>[0],
    registry as Parameters<typeof fetchSipaResolverRecords>[1],
  )
  logger.log("[OxideRegistration] resolver records", {
    count: records.length,
    records: records.map((record) => ({
      owner: record.owner,
      l2Address: record.l2Address,
      url: record.url,
      depositPool: record.depositPool,
      depositFeeStore: record.depositFeeStore,
    })),
  })
  const record = selectManifestSipaResolver(records, {
    pool,
    depositFeeStore,
    resolverGatewayUrl: tuple.resolverGatewayUrl,
    ...RESOLVER_SELECTION_POLICY,
  })
  logger.log("[OxideRegistration] selected resolver", {
    owner: record.owner,
    l2Address: record.l2Address,
    url: record.url,
  })
  return record.owner as Address
}

/**
 * The a1 account factory to predict against. On mainnet oxide ships no factory
 * (prod.json's `accountFactory` is zero), so we deploy our own OxideAccountFactory
 * and read it from the published address registry. On testnet/sandbox the factory
 * is oxide's, carried in the manifest tuple. Both branches are L1-format +
 * non-zero validated, failing closed with a named error rather than predicting a
 * garbage account from a stale/empty slot (a mid-redeploy manifest can ship
 * without `accountFactory`).
 */
export async function resolveOxideAccountFactory(deps: {
  network: Network
  tuple: OxideEnvTuple
  getRegistryL1Addresses: () => Promise<{ factory: string }>
}): Promise<Address> {
  if (deps.network !== Network.MAINNET) {
    return requireNonZeroL1Address(
      deps.tuple.accountFactory,
      "oxide manifest accountFactory",
    ) as Address
  }
  const { factory } = await deps.getRegistryL1Addresses()
  return requireNonZeroL1Address(factory, "l1Addresses.mainnet.factory") as Address
}

/**
 * Map a resolved OxideEnvTuple into the a1 registration env. The a1 inputs
 * (registry / entryPoint / ensDomain, plus the resolved factory) are required —
 * a missing field means this deployment isn't a1-capable. The factory is supplied
 * (from `resolveOxideAccountFactory`) rather than read off the tuple, since on
 * mainnet it comes from the registry, not the manifest.
 */
export function oxideEnvFromTuple(
  tuple: OxideEnvTuple,
  opts: { resolver: Address; l1ChainId: number; accountFactory: Address },
): OxideRegistrationEnv {
  const { registry, entryPoint, ensDomain } = tuple
  if (!registry || !opts.accountFactory || !entryPoint || !ensDomain) {
    throw new Error(
      "oxide manifest lacks the a1 shared block (registry / accountFactory / entryPoint / ensDomain) — " +
        "a1 onboarding requires a dev.json-shaped deployment",
    )
  }
  // rollupVersion binds the name to a specific rollup (it feeds SP-B's SIPA derivation), so a
  // missing/blank value must fail hard rather than coerce to BigInt("") === 0n and record a 0.
  if (!/^\d+$/.test(tuple.rollupVersion ?? "")) {
    throw new Error(
      `oxide manifest has a missing or non-numeric rollupVersion ("${tuple.rollupVersion}") — ` +
        "a1 onboarding needs it to bind the name to the rollup",
    )
  }
  return {
    registry: registry as Address,
    factory: opts.accountFactory,
    entryPoint: entryPoint as Address,
    ensDomain,
    resolver: opts.resolver,
    rollupVersion: BigInt(tuple.rollupVersion),
    l1ChainId: opts.l1ChainId,
  }
}

/** Wrap a viem L1 PublicClient in the reads the registration flow needs. */
export function createOxideL1Reader(publicClient: PublicClient): OxideL1Reader {
  // @oxide/l1-contracts is typed against @aztec/viem; the mobile app uses viem
  // directly. The two viem copies are runtime-identical but nominally distinct to
  // tsc, so bridge the client at the call boundary.
  const client = publicClient as unknown as Parameters<typeof predictAccountAddress>[0]
  return {
    predictAccountAddress: (factory, bootstrap) => predictAccountAddress(client, factory, bootstrap),
    getAccountNonce: (entryPoint, account) => getAccountNonce(client, entryPoint, account),
    readUserAddress: (registry, nameHash) => readUserAddress(client, registry, nameHash),
    getUserOpHash: (entryPoint, op) =>
      getUserOpHash(client, entryPoint, op as unknown as Parameters<typeof getUserOpHash>[2]),
    getAuthKeys: (account) => getAuthKeys(client, account),
  }
}

/**
 * The current account's passkey public key as an oxide r1 key, or undefined if none is
 * stored yet. Reads the STORED key only — no passkey ceremony — so registration installs
 * the first r1 key popup-free in the sponsored batch.
 */
export async function resolveStoredR1Key(): Promise<R1PublicKeyArg | undefined> {
  const data = await AccountStorage.get().getWebAuthnDataForCurrentAccount()
  return data ? pubkeyToR1KeyArg(data.pubkey) : undefined
}
