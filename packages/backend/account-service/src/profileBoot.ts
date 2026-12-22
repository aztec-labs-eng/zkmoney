/**
 * Boot config from the profile: fetch, verify identity, resolve the version, follow its oxide
 * pointer for the L1 contracts the claim server signs against. Env and fetch injected — testable
 * without the database, signers or Express app. Resolution happens ONCE, at boot: an oxide roll or
 * version cutover strands registration until the service restarts, and the boot log makes that a
 * one-line diagnosis.
 */

import {
  fetchConfigProfile,
  isL2ContractEntry,
  pinnedProfileUrl,
  resolveVersion,
} from "@obsidion/config-client"
import type {
  ArtifactPinResolverInput,
  ConfigProfile,
  ConfigVersion,
} from "@obsidion/config-client"
import type { Network } from "@obsidion/core/constants"
import { isAllZeroHex, requireNonZeroL1Address } from "@obsidion/core/oxide"
import { StablecoinWithdrawalExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { type Address, parseAbi } from "viem"

import { createL1PublicClient } from "./clients.js"
import { loadOxideManifest } from "./oxideManifest.js"
import { createRetryingFetch } from "./retryingFetch.js"

export interface ProfileBootEnv {
  CONFIG_PROFILE_URL?: string
  CONFIG_EXPECTED_PROFILE_ID?: string
  NETWORK?: string
  /** Optional: pin a version instead of following `current`. */
  CONFIG_VERSION?: string
  /** TEMPORARY (registry fallback below): the keyed endpoint that wins over the profile's node. */
  OXIDE_ACCOUNT_L1_RPC_URL?: string
}

// TEMPORARY — remove once oxide's manifest carries registrationController. A manifest published
// before oxide added the field omits a controller the registry already has blessed, so the boot
// reads it from the registry instead of issuing no terms.
export type RegistrationControllerReader = (
  registry: Address,
  rpcUrl: string,
  chainId: bigint,
) => Promise<Address | undefined>

const REGISTRY_CONTROLLER_ABI = parseAbi([
  "function registrationController() view returns (address)",
])

export type WithdrawalFeeReader = (
  executor: Address,
  rpcUrl: string,
  chainId: bigint,
) => Promise<bigint>

const readWithdrawalFeeFromExecutor: WithdrawalFeeReader = (executor, rpcUrl, chainId) =>
  createL1PublicClient(rpcUrl, chainId).readContract({
    address: executor,
    abi: StablecoinWithdrawalExecutorAbi,
    functionName: "FEE",
  }) as Promise<bigint>

const readRegistrationControllerFromRegistry: RegistrationControllerReader = async (
  registry,
  rpcUrl,
  chainId,
) => {
  const controller = await createL1PublicClient(rpcUrl, chainId).readContract({
    address: registry,
    abi: REGISTRY_CONTROLLER_ABI,
    functionName: "registrationController",
  })
  return isAllZeroHex(controller) ? undefined : controller
}

/** Where each value came from. `manifestGitSha` cannot be recovered once the resolver returns, and
 *  the boot event is the only record of which deployment a process is enforcing. */
export interface ProfileProvenance {
  profileId: string
  versionId: string
  network: string
  profileUrl: string
  manifestUrl: string
  manifestGitSha: string
  /** TEMPORARY (registry fallback): where the controller came from. */
  registrationControllerSource: "manifest" | "registry" | "none"
}

export interface ResolvedProfileConfig {
  chainId: bigint
  l1RpcUrl: string
  registry: Address
  /** Absent (or zero — oxide's placeholder convention) on a manifest deployed pre-controller. */
  registrationController?: Address
  /** Absent (or zero — oxide's placeholder) where oxide's ERC-4337 stack is not deployed. */
  accountFactory?: Address
  /** The wire domain names register under (`namehash(<tag>.<ensDomain>)`); absent on a sandbox manifest. */
  ensDomain?: string
  /** The pinned deployment's stablecoin withdrawal executor `FEE()`, the same amount as the protocol fee a golden
   *  ticket's burn pays; absent where it could not be read. */
  withdrawalFee?: bigint
  /** The pinned deployment's L2 token, the token a golden-ticket paylink note must carry. */
  l2Token: string
  /** The resolved version's Aztec node, the one the golden-ticket route reads note-hash roots from. */
  nodeUrl: string
  /** From the resolved version; absent where it states no such entry. */
  paylinkDirectClassId?: string
  paylinkEmailClassId?: string
  /** The resolved version's reviewed artifact manifest, fetched only when a ticket names an older class. */
  artifactManifest: ArtifactPinResolverInput
  provenance: ProfileProvenance
}

function l2ClassId(version: ConfigVersion, name: string): string | undefined {
  const entry = version.contracts[name]
  return entry && isL2ContractEntry(entry) ? entry.classId : undefined
}

function required(env: ProfileBootEnv, key: keyof ProfileBootEnv): string {
  const value = env[key]
  if (!value) throw new Error(`account-service: ${key} is required — refusing to start`)
  return value
}

function assertIdentity(profile: ConfigProfile, env: ProfileBootEnv, profileUrl: string): void {
  // Two mixup axes, two checks: `network` catches the wrong chain, `profileId` catches the wrong
  // profile on the right chain. The URL is untrusted config and cannot vouch for itself.
  if (profile.network !== env.NETWORK) {
    throw new Error(
      `account-service: profile "${profile.profileId}" is for network "${profile.network}" but ` +
        `NETWORK is "${env.NETWORK}"`,
    )
  }
  const expected = required(env, "CONFIG_EXPECTED_PROFILE_ID")
  if (profile.profileId !== expected) {
    throw new Error(
      `account-service: profile at ${profileUrl} identifies as "${profile.profileId}" but ` +
        `CONFIG_EXPECTED_PROFILE_ID is "${expected}"`,
    )
  }
}

export async function resolveProfileConfig(
  env: ProfileBootEnv,
  deps: {
    fetchImpl?: typeof fetch
    readRegistrationController?: RegistrationControllerReader
    readWithdrawalFee?: WithdrawalFeeReader
  } = {},
): Promise<ResolvedProfileConfig> {
  const profileUrl = required(env, "CONFIG_PROFILE_URL")
  required(env, "CONFIG_EXPECTED_PROFILE_ID")
  const network = required(env, "NETWORK") as Network

  const fetchImpl = createRetryingFetch({ fetchImpl: deps.fetchImpl })
  // A pin is the version's own document beside current.json; resolveVersion below still checks
  // the served document carries it.
  const profile = await fetchConfigProfile(pinnedProfileUrl(profileUrl, env.CONFIG_VERSION), {
    fetchImpl,
  })
  assertIdentity(profile, env, profileUrl)

  const { versionId, version } = resolveVersion(profile, env.CONFIG_VERSION)

  const { tuple, chainId: manifestChainId } = await loadOxideManifest({
    manifestUrl: version.oxide.manifestUrl,
    portal: version.oxide.portal,
    network,
    expectedGitSha: version.oxide.expectedGitSha,
    fetchImpl,
  })

  // Both sides are normalized to bigint upstream; without this check a testnet profile pointing
  // at a mainnet manifest boots clean.
  const profileChainId = BigInt(profile.shared.l1ChainId)
  if (profileChainId !== manifestChainId) {
    throw new Error(
      `account-service: profile l1ChainId ${profileChainId} disagrees with oxide manifest ` +
        `chainId ${manifestChainId} (${version.oxide.manifestUrl})`,
    )
  }

  // Optional on the tuple — a missing one would otherwise surface deep in a signing path.
  const registry = requireNonZeroL1Address(tuple.registry, "registry") as Address
  const accountFactory =
    tuple.accountFactory && !isAllZeroHex(tuple.accountFactory)
      ? (requireNonZeroL1Address(tuple.accountFactory, "accountFactory") as Address)
      : undefined
  // Absent or zero (oxide's placeholder) means no controller; anything else must be a real address
  // or it would only fail later, inside SignedTerms typed-data construction.
  let registrationController =
    tuple.registrationController && !isAllZeroHex(tuple.registrationController)
      ? (requireNonZeroL1Address(tuple.registrationController, "registrationController") as Address)
      : undefined

  // TEMPORARY — remove once oxide's manifest carries registrationController. Same RPC rule as
  // loadConfig: a non-blank env endpoint wins over the profile's public node. A failed read is
  // today's outcome (no terms), logged rather than refused so an RPC blip cannot crash-loop the task.
  // Only the error's name is logged: a viem error quotes the endpoint, and the env one is keyed.
  let registrationControllerSource: ProfileProvenance["registrationControllerSource"] = "manifest"
  if (!registrationController) {
    registrationControllerSource = "none"
    const rpcUrl = env.OXIDE_ACCOUNT_L1_RPC_URL?.trim() || version.l1RpcUrl
    try {
      const read = await (
        deps.readRegistrationController ?? readRegistrationControllerFromRegistry
      )(registry, rpcUrl, profileChainId)
      if (read) {
        registrationController = requireNonZeroL1Address(read, "registrationController") as Address
        registrationControllerSource = "registry"
      }
    } catch (err) {
      console.warn(
        "account-service: registrationController read from the registry failed; booting without terms",
        { error: err instanceof Error ? err.name : typeof err },
      )
    }
  }

  // Only a golden ticket prices off it, and loadConfig refuses one without it; a failed read is logged
  // rather than refused, as above.
  let withdrawalFee: bigint | undefined
  if (tuple.stablecoinWithdrawalExecutor && !isAllZeroHex(tuple.stablecoinWithdrawalExecutor)) {
    try {
      withdrawalFee = await (deps.readWithdrawalFee ?? readWithdrawalFeeFromExecutor)(
        tuple.stablecoinWithdrawalExecutor as Address,
        env.OXIDE_ACCOUNT_L1_RPC_URL?.trim() || version.l1RpcUrl,
        profileChainId,
      )
    } catch (err) {
      console.warn("account-service: withdrawal fee read failed", {
        error: err instanceof Error ? err.name : typeof err,
      })
    }
  }

  return Object.freeze({
    chainId: profileChainId,
    l1RpcUrl: version.l1RpcUrl,
    registry,
    registrationController,
    accountFactory,
    ensDomain: tuple.ensDomain?.trim() || undefined,
    withdrawalFee,
    l2Token: tuple.l2Token,
    nodeUrl: version.nodeUrl,
    paylinkDirectClassId: l2ClassId(version, "paylinkDirect"),
    paylinkEmailClassId: l2ClassId(version, "paylinkEmail"),
    artifactManifest: Object.freeze({
      profileUrl,
      profileId: profile.profileId,
      versionId,
      expectedSha256: version.artifactManifestSha256,
    }),
    provenance: Object.freeze({
      profileId: profile.profileId,
      versionId,
      network: profile.network,
      profileUrl,
      manifestUrl: version.oxide.manifestUrl,
      manifestGitSha: tuple.gitSha,
      registrationControllerSource,
    }),
  })
}
