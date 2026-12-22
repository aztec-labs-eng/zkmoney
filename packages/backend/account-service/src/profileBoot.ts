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
  CONFIG_VERSION?: string
  OXIDE_ACCOUNT_L1_RPC_URL?: string
}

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

export interface ProfileProvenance {
  profileId: string
  versionId: string
  network: string
  profileUrl: string
  manifestUrl: string
  manifestGitSha: string
  registrationControllerSource: "manifest" | "registry" | "none"
}

export interface ResolvedProfileConfig {
  chainId: bigint
  l1RpcUrl: string
  registry: Address
  registrationController?: Address
  accountFactory?: Address
  ensDomain?: string
  withdrawalFee?: bigint
  l2Token: string
  nodeUrl: string
  paylinkDirectClassId?: string
  paylinkEmailClassId?: string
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

  const profileChainId = BigInt(profile.shared.l1ChainId)
  if (profileChainId !== manifestChainId) {
    throw new Error(
      `account-service: profile l1ChainId ${profileChainId} disagrees with oxide manifest ` +
        `chainId ${manifestChainId} (${version.oxide.manifestUrl})`,
    )
  }

  const registry = requireNonZeroL1Address(tuple.registry, "registry") as Address
  const accountFactory =
    tuple.accountFactory && !isAllZeroHex(tuple.accountFactory)
      ? (requireNonZeroL1Address(tuple.accountFactory, "accountFactory") as Address)
      : undefined
  let registrationController =
    tuple.registrationController && !isAllZeroHex(tuple.registrationController)
      ? (requireNonZeroL1Address(tuple.registrationController, "registrationController") as Address)
      : undefined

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
