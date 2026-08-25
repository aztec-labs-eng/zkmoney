/**
 * Wiring helpers that assemble the real collaborators the registration session and
 * resume tick consume: the a1 environment from the resolved OxideEnvTuple, and the
 * L1 reads backed by a viem PublicClient + @oxide/l1-contracts.
 */

import type { Address, Hex, PublicClient } from "viem"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  type R1PublicKeyArg,
  type SipaDeployArgs,
  getAccountNonce,
  getAuthKeys,
  getUser,
  getUserOpHash,
  predictAccountAddress,
  predictSIPA,
  readUserAddress,
} from "@oxide/l1-contracts"
import type { OxideEnvTuple, RegistrationRecord } from "@obsidion/core/types"
import { requireNonZeroL1Address } from "@obsidion/core/oxide"
import { REGISTRATION_FEE, REGISTRATION_MIN } from "@obsidion/core/constants"
import {
  MAX_NONCE,
  Network,
  SipaSelfResolver,
  fetchSipaResolverRecords,
  readDepositFee,
  readFundingTransfers,
  readRegistrationSIPAImplementation,
  readSweepEvents,
  resolverSelectionPolicy,
  selectManifestSipaResolver,
  type SipaResolverRecord,
} from "@obsidion/sdk"
import { logger } from "src/utils/logger"

import { AccountStorage } from "../core/storages/AccountStorage"
import type {
  OxideL1Reader,
  OxideRegistrationEnv,
  RegistrationDepositReader,
  RegistrationSipaDeriver,
} from "./oxideRegistration"
import { deriveStealthKey } from "./oxideAccountKeys"
import { encodeRegistrationData, registrationCommitment } from "./oxideRegistrationData"
import { pubkeyToR1KeyArg } from "./oxideWebAuthn"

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
  network: Network,
): Promise<Address> {
  const { registry, pool, depositFeeStore } = tuple
  if (!registry || !pool || !depositFeeStore) {
    throw new Error(
      "oxide manifest lacks the resolver-selection surface (registry / pool / depositFeeStore) — " +
        "signup needs it to record a live resolver",
    )
  }
  const records = await fetchSipaResolverRecords(
    publicClient as Parameters<typeof fetchSipaResolverRecords>[0],
    registry as Parameters<typeof fetchSipaResolverRecords>[1],
  )
  const record = selectManifestSipaResolver(records, {
    pool,
    depositFeeStore,
    resolverGatewayUrl: tuple.resolverGatewayUrl,
    ...resolverSelectionPolicy(network),
  })
  logger.info("[oxideRegistration] signup resolver:", record.owner, `(${records.length} records)`)
  return record.owner as Address
}

/**
 * The a1 account factory to predict against. On mainnet oxide ships no factory
 * (prod.json's `accountFactory` is zero), so we deploy our own OxideAccountFactory
 * and read it from the published address registry — L1-format + non-zero validated,
 * failing closed rather than predicting a garbage account from a stale/empty slot.
 * On testnet/sandbox the factory is oxide's, carried in the manifest tuple, returned
 * unchanged (validation stays mainnet-only so testnet behavior is byte-for-byte).
 */
export async function resolveOxideAccountFactory(deps: {
  network: Network
  tuple: OxideEnvTuple
  getRegistryL1Addresses: () => Promise<{ factory: string }>
}): Promise<Address> {
  if (deps.network !== Network.MAINNET) {
    return deps.tuple.accountFactory as Address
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
  const { registry, entryPoint, ensDomain, token } = tuple
  if (!registry || !opts.accountFactory || !ensDomain || !token) {
    throw new Error(
      "oxide manifest lacks the registration shared block (registry / accountFactory / ensDomain / token) — " +
        "deposit registration requires a dev.json-shaped deployment",
    )
  }
  // rollupVersion binds the name to a specific rollup (it feeds SP-B's SIPA derivation), so a
  // missing/blank value must fail hard rather than coerce to BigInt("") === 0n and record a 0.
  if (!/^\d+$/.test(tuple.rollupVersion ?? "")) {
    throw new Error(
      `oxide manifest has a missing or non-numeric rollupVersion ("${tuple.rollupVersion}") — ` +
        "registration needs it to bind the name to the rollup",
    )
  }
  return {
    registry: registry as Address,
    factory: opts.accountFactory,
    // Retained for the minimal migration relay (updateUserL2Address); registration itself is bundler-free.
    entryPoint: entryPoint as Address | undefined,
    ensDomain,
    resolver: opts.resolver,
    rollupVersion: BigInt(tuple.rollupVersion),
    l1ChainId: opts.l1ChainId,
    feeToken: token as Address,
  }
}

/**
 * A stable (day, nonce) for a registration SIPA, derived from its nameHash. Unlike a plain
 * self-broadcast (fresh nonce per view), a registration SIPA must re-derive to the SAME address on
 * resume — the sender may already hold it — so the derivation is deterministic in the name.
 */
function registrationDayNonce(nameHash: Hex): { day: number; nonce: number } {
  const n = BigInt(nameHash)
  return { day: Number((n / BigInt(MAX_NONCE)) % 100_000n), nonce: Number(n % BigInt(MAX_NONCE)) }
}

/**
 * The registration SIPA deriver: it self-resolves against the manifest resolver's registry key (so
 * the deposit note is discoverable) and commits the SIPA to `keccak256(registrationData)`, deriving
 * non-resweepable (a registration is one-shot). The resolver record is fetched once and cached.
 */
export function createRegistrationSipaDeriver(deps: {
  publicClient: PublicClient
  env: OxideRegistrationEnv
  tuple: OxideEnvTuple
  network: Network
}): RegistrationSipaDeriver {
  const { pool, depositFeeStore } = deps.tuple
  if (!pool || !depositFeeStore) {
    throw new Error("oxide manifest lacks pool / depositFeeStore — registration SIPA derivation needs them")
  }
  let resolverRecord: SipaResolverRecord | undefined
  const getResolver = async (): Promise<SipaResolverRecord> => {
    if (resolverRecord) return resolverRecord
    const records = await fetchSipaResolverRecords(deps.publicClient, deps.env.registry)
    resolverRecord = selectManifestSipaResolver(records, {
      pool,
      depositFeeStore,
      resolverGatewayUrl: deps.tuple.resolverGatewayUrl,
      ...resolverSelectionPolicy(deps.network),
    })
    return resolverRecord
  }

  return async (input) => {
    const resolver = await getResolver()
    const stealth = deriveStealthKey(input.masterSecret)
    const { day, nonce } = registrationDayNonce(input.nameHash)
    const selfResolver = new SipaSelfResolver(stealth.scalar, resolver.resolverPublicKey)
    const resolution = await selfResolver.resolve(AztecAddress.fromStringUnsafe(input.l2Address), day, nonce)
    const record: RegistrationRecord = {
      nameHash: input.nameHash,
      owner: input.owner,
      publicKey: { x: stealth.publicKey.x, y: stealth.publicKey.y },
      l2Address: input.l2Address,
      resolver: resolver.owner as Hex,
      rollupVersion: deps.env.rollupVersion,
      beneficiaryId: BigInt(input.beneficiaryId),
      // The remainder recipient the SIPA base bridges the post-fee deposit to: the owner's stealth
      // recipient commitment, the same value the broadcast SIPANote commits to.
      recipientCommitment: resolution.recipientHash.toString() as Hex,
    }
    const registrationData = encodeRegistrationData(record)
    // The registration SIPA is the registration intent: a RegistrationSIPA clone whose single
    // committed word is intentHash = keccak256(registrationData). Derivation is the deposit path's
    // (predictSIPA), delegating to the registration implementation and non-resweepable.
    const registration = registrationCommitment(record)
    const implementation = await readRegistrationSIPAImplementation(deps.publicClient, deps.env.registry)
    const recoveryAddress = resolution.recoveryAddress.toString() as Address
    const sipaArgs: SipaDeployArgs = {
      implementation,
      intentHash: registration,
      recoveryAddress,
      rollupVersion: deps.env.rollupVersion,
      depositPool: resolver.depositPool,
      depositFeeStore: resolver.depositFeeStore,
      resweepable: false,
    }
    const sipaAddress = await predictSIPA(
      deps.publicClient,
      deps.env.registry,
      implementation,
      registration,
      recoveryAddress,
      deps.env.rollupVersion,
      resolver.depositPool,
      resolver.depositFeeStore,
      false,
    )
    return {
      sipaAddress,
      recipientCommitment: resolution.recipientHash.toString() as Hex,
      sipaArgs,
      registrationData,
      registration,
      stealthScalar: stealth.scalar,
      // The note-delivery pair the new broadcast passes so the contract recomputes this same
      // recipient commitment and delivers the recipient their SIPANote.
      recipient: input.l2Address,
      sharedSecretSalt: resolution.messageSecret.toString() as Hex,
    }
  }
}

const REGISTRATION_IMMUTABLES_ABI = [
  {
    name: "REGISTRATION_MIN",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    name: "REGISTRATION_FEE",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
] as const

/**
 * L1 deposit/sweep reads for the detection tick. The `floor` prices the registry's own requirement
 * (the signed terms when held, else `REGISTRATION_MIN` + `REGISTRATION_FEE`), never below
 * the token's bridge skim so a fee-less deployment's dust deposit still doesn't read funded. The
 * immutables come from the chain (read once, cached); the mirrored constants only answer a failed
 * read. The floor is a progress signal — the Registry read is the authoritative confirmation.
 */
export function createRegistrationDepositReader(deps: {
  publicClient: PublicClient
  depositFeeStore: Address
  /** AccountRegistry — holds the schedule immutables on pre-controller-split pins. */
  registry: Address
  /** The blessed RegistrationController; when present its immutables price the default floor
   *  (the schedule moved off the registry at the controller split). */
  registrationController?: Address
  /** This account's signed-terms amounts when the wallet holds them (the record has no bearer
   *  material); undefined prices the floor off the immutable schedule. */
  termsFor?: (account: string) => { fee: bigint; minDeposit: bigint } | undefined
}): RegistrationDepositReader {
  const scheduleHolder = deps.registrationController ?? deps.registry
  let immutables: Promise<{ min: bigint; fee: bigint }> | undefined
  const registrationImmutables = () =>
    (immutables ??= Promise.all([
      deps.publicClient.readContract({
        address: scheduleHolder,
        abi: REGISTRATION_IMMUTABLES_ABI,
        functionName: "REGISTRATION_MIN",
      }),
      deps.publicClient.readContract({
        address: scheduleHolder,
        abi: REGISTRATION_IMMUTABLES_ABI,
        functionName: "REGISTRATION_FEE",
      }),
    ]).then(
      ([min, fee]) => ({ min, fee }),
      (err) => {
        immutables = undefined
        logger.warn("registration immutables read failed; floor falls back to mirrored constants", {
          error: String(err),
        })
        return { min: REGISTRATION_MIN, fee: REGISTRATION_FEE }
      },
    ))
  return {
    readFunding: async (sipa, token) =>
      (await readFundingTransfers(deps.publicClient, token, sipa)).map((t) => ({
        amount: t.amount,
        txHash: t.txHash,
      })),
    readSweeps: async (sipa) =>
      (await readSweepEvents(deps.publicClient, sipa)).map((s) => ({ txHash: s.txHash })),
    floor: async (token, account) => {
      const terms = deps.termsFor?.(account)
      const [schedule, skim] = await Promise.all([
        terms
          ? Promise.resolve({ min: terms.minDeposit, fee: terms.fee })
          : registrationImmutables(),
        readDepositFee(deps.publicClient, deps.depositFeeStore, token),
      ])
      const owed = schedule.min + schedule.fee
      return owed > skim ? owed : skim
    },
  }
}

/** Wrap a viem L1 PublicClient in the reads the registration flow needs. */
export function createOxideL1Reader(publicClient: PublicClient): OxideL1Reader {
  const client = publicClient as Parameters<typeof predictAccountAddress>[0]
  return {
    predictAccountAddress: (factory, bootstrap) =>
      predictAccountAddress(client, factory, bootstrap),
    getAccountNonce: (entryPoint, account) => getAccountNonce(client, entryPoint, account),
    readUserAddress: (registry, nameHash) => readUserAddress(client, registry, nameHash),
    getUser: (registry, account) => getUser(client, registry, account),
    getUserOpHash: (entryPoint, op) =>
      getUserOpHash(client, entryPoint, op as Parameters<typeof getUserOpHash>[2]),
    getAuthKeys: (account) => getAuthKeys(client, account),
    getCode: (address) => publicClient.getCode({ address }),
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
