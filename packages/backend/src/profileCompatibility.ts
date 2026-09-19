import { NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { getFeeJuiceBalance } from "@aztec/aztec.js/utils"
import { RegistryArtifact } from "@aztec/ethereum/l1-artifacts"
import { EmbeddedWallet } from "@aztec/wallets/embedded"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { NamePortalAbi } from "@oxide/l1-contracts"
import { createPublicClient, http, getContractAddress, type Hex } from "viem"
import {
  configProfileSchema,
  isL2ContractEntry,
  resolveWalletProfileDocument,
  type ConfigProfile,
  type ConfigVersion,
} from "@obsidion/config-client"
import type { Network } from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple, pinnedEntryPolicy } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  ClaimFPCContract,
  DEFAULT_CONTRACTS,
  createNode,
  getHardcodedArtifact,
  getSipaBroadcasterArtifact,
} from "@obsidion/sdk"
import {
  buildClaimFpcConfig,
  hashClaimFpcConfig,
  hashDecodedClaimFpcConfig,
  resolveClaimFpcPerCallPins,
  resolveDomainOwnerPubKey,
} from "./claimFpcConfig.js"
import { validateFactoryOnChain } from "./accountFactory.js"

export type CompatibilityCheck = "prepare" | "runtime"

export interface ProfileCompatibilityInput {
  profile: unknown
  profileId: string
  network: string
  check: CompatibilityCheck
  nodeApiKey?: string
}

export interface DeploymentFacts {
  entry: OxideEnvTuple
  l1ChainId: number
  node: { l1ChainId: number; rollupVersion: string; registry: string; rollup: string }
  pinnedAztec: { registry: string; rollup: string }
  bundledClasses: { claimFpc: string; token: string; broadcaster: string }
  instanceClasses: { l2Token?: string; l2SipaBroadcaster?: string; claimFpc?: string }
  claimFpc: { feeJuice: bigint; configured: boolean; configHash: string }
  intended: { configHash: string; domainOwnerPubKey: string }
  accountService?: {
    healthy: boolean
    registry?: string
    chainId?: string
    domainOwnerPubKey?: string
  }
}

export interface ProfileCompatibility {
  profileId: string
  versionId: string
  portal: string
  configurationHash: string
}

const same = (a: string | undefined, b: string | undefined) =>
  a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase()

function claimFpcPin(version: ConfigVersion) {
  const pin = version.contracts.claimFpc
  const configHash = pin && isL2ContractEntry(pin) ? pin.meta?.configHash : undefined
  if (!pin || !isL2ContractEntry(pin) || !pin.address || typeof configHash !== "string")
    throw new Error("The profile has no complete ClaimFPC pin")
  return { address: pin.address, classId: pin.classId, configHash }
}

export function selectPinnedDeployment(profile: ConfigProfile, manifest: unknown): OxideEnvTuple {
  const version = currentVersion(profile)
  return extractPinnedOxideEnvTuple(
    manifest,
    { portal: version.oxide.portal },
    pinnedEntryPolicy({
      network: profile.network as Network,
      expectedGitSha: version.oxide.expectedGitSha,
    }),
  ).tuple
}

function currentVersion(profile: ConfigProfile): ConfigVersion {
  return resolveWalletProfileDocument(profile, {
    expectedProfileId: profile.profileId,
    network: profile.network,
    source: "profile compatibility",
  }).version
}

export function assertCompatible(
  profile: ConfigProfile,
  facts: DeploymentFacts,
  check: CompatibilityCheck,
): void {
  const version = currentVersion(profile)
  const { shared } = profile
  const { entry } = facts
  if (entry.chainId !== String(shared.l1ChainId) || entry.rollupVersion !== shared.rollupVersion)
    throw new Error("The pinned Oxide deployment is on another network than the profile")
  if (facts.l1ChainId !== shared.l1ChainId)
    throw new Error("The profile L1 RPC serves another chain than the profile declares")
  if (
    facts.node.l1ChainId !== shared.l1ChainId ||
    facts.node.rollupVersion !== shared.rollupVersion
  )
    throw new Error("The profile and Aztec node networks differ")
  if (
    !same(facts.node.registry, facts.pinnedAztec.registry) ||
    !same(facts.node.rollup, facts.pinnedAztec.rollup)
  )
    throw new Error("The Aztec node serves another rollup than the pinned deployment resolves")
  const pin = claimFpcPin(version)
  if (!same(pin.address, entry.fpcBeneficiary))
    throw new Error("The profile ClaimFPC differs from the pinned deployment's beneficiary")
  if (!same(facts.bundledClasses.claimFpc, pin.classId))
    throw new Error("The bundled ClaimFPC artifact differs from the pinned ClaimFPC class")
  if (!same(facts.instanceClasses.claimFpc, pin.classId))
    throw new Error("The ClaimFPC instance is absent or has another class")
  if (
    !same(facts.instanceClasses.l2Token, facts.bundledClasses.token) ||
    !same(facts.instanceClasses.l2SipaBroadcaster, facts.bundledClasses.broadcaster)
  )
    throw new Error("The bundled L2 artifacts differ from the pinned deployment's classes")
  if (facts.claimFpc.feeJuice === 0n) throw new Error("The ClaimFPC has no fee juice")
  if (!facts.claimFpc.configured) throw new Error("The ClaimFPC is not configured")
  if (!same(facts.claimFpc.configHash, pin.configHash))
    throw new Error("The ClaimFPC configuration differs from the profile pin")
  if (!same(facts.intended.configHash, pin.configHash))
    throw new Error("The profile ClaimFPC configuration does not support the pinned deployment")
  if (check === "prepare") return
  const service = facts.accountService
  if (!service?.healthy) throw new Error("The account service is unavailable")
  if (
    !same(service.registry, entry.registry) ||
    service.chainId !== String(shared.l1ChainId) ||
    !same(service.domainOwnerPubKey, facts.intended.domainOwnerPubKey)
  )
    throw new Error("The account service serves another deployment than the profile pins")
}

async function classIdOf(artifact: Awaited<ReturnType<typeof getHardcodedArtifact>>) {
  return (await getContractClassFromArtifact(artifact)).id.toString()
}

async function fetchJson(url: string | URL): Promise<Record<string, unknown> | undefined> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), cache: "no-store" })
  return response.ok ? ((await response.json()) as Record<string, unknown>) : undefined
}

const asString = (value: unknown) => (typeof value === "string" ? value : undefined)

export function domainOwnerKeySource(check: CompatibilityCheck, accountServiceUrl: string) {
  return check === "runtime" ? { accountServiceUrl } : {}
}

export function withoutUrlCredentials(text: string) {
  return text.replace(/https?:\/\/\S+/gi, (match) => {
    const trailing = /[.,;:!?)\]}'"<>]+$/.exec(match)?.[0] ?? ""
    const candidate = match.slice(0, match.length - trailing.length)
    try {
      const url = new URL(candidate)
      return `${url.protocol}//${url.host}${trailing}`
    } catch {
      return `[url removed]${trailing}`
    }
  })
}

async function accountServiceFacts(accountServiceUrl: string) {
  const health = await fetchJson(new URL("health", accountServiceUrl))
  const domain = await fetchJson(new URL("domain/info", accountServiceUrl))
  return {
    healthy: health?.status === "ok",
    registry: asString(domain?.registry),
    chainId: domain?.chainId === undefined ? undefined : String(domain.chainId),
    domainOwnerPubKey: asString(domain?.domainOwnerPubKey),
  }
}

async function gatherFacts(
  profile: ConfigProfile,
  version: ConfigVersion,
  check: CompatibilityCheck,
  nodeApiKey?: string,
): Promise<DeploymentFacts> {
  const manifest = await fetchJson(version.oxide.manifestUrl)
  if (!manifest)
    throw new Error(
      `The Oxide manifest at ${withoutUrlCredentials(version.oxide.manifestUrl)} is unavailable`,
    )
  const entry = selectPinnedDeployment(profile, manifest)
  const pin = claimFpcPin(version)
  const l1 = createPublicClient({ transport: http(version.l1RpcUrl) })
  const l1ChainId = await l1.getChainId()
  const factory = entry.accountFactory as Hex
  await validateFactoryOnChain(l1, factory, profile.shared.l1ChainId)
  if (!entry.namePortal)
    throw new Error(
      "The pinned Oxide deployment carries no NamePortal, so its Aztec registry is unknown",
    )
  const aztecRegistry = await l1.readContract({
    address: entry.namePortal as Hex,
    abi: NamePortalAbi,
    functionName: "AZTEC_REGISTRY",
  })
  const aztecRollup = await l1.readContract({
    address: aztecRegistry,
    abi: RegistryArtifact.contractAbi,
    functionName: "getRollup",
    args: [BigInt(profile.shared.rollupVersion)],
  })
  const node = createNode(version.nodeUrl, nodeApiKey)
  const info = await node.getNodeInfo()
  const claimFpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
  const tokenArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)
  const broadcasterArtifact = await getSipaBroadcasterArtifact()
  const instanceClass = async (address: string | undefined) => {
    if (!address) return undefined
    const instance = await node.getContract(AztecAddress.fromStringUnsafe(address))
    return instance?.currentContractClassId.toString()
  }
  const accountServiceUrl = version.accountServiceUrl.replace(/\/?$/, "/")
  const domainOwnerPubKey = await resolveDomainOwnerPubKey(
    domainOwnerKeySource(check, accountServiceUrl),
  )
  const intended = await buildClaimFpcConfig({
    l1,
    chainId: profile.shared.l1ChainId,
    registry: entry.registry as Hex,
    namePortal: entry.namePortal as Hex,
    factory,
    implementation: getContractAddress({ from: factory, nonce: 1n }),
    domainOwnerPubKey,
    claimFpcArtifact,
    surface: {
      ...resolveClaimFpcPerCallPins(entry),
      artifacts: {
        token: tokenArtifact,
        paylinkDirect: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect),
        paylinkEmail: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail),
        account: await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlpha),
        sipaBroadcaster: broadcasterArtifact,
      },
    },
  })
  const address = AztecAddress.fromStringUnsafe(pin.address)
  const instance = await node.getContract(address)
  const claimFpc = { feeJuice: 0n, configured: false, configHash: "" }
  if (instance) {
    claimFpc.feeJuice = await getFeeJuiceBalance(address, node)
    const wallet = await EmbeddedWallet.create(node, { ephemeral: true })
    try {
      await wallet.registerContract(instance, claimFpcArtifact)
      const contract = ClaimFPCContract.at(address, claimFpcArtifact, wallet)
      claimFpc.configured = (
        await contract.methods.is_configured().simulate({ from: NO_FROM })
      ).result
      if (claimFpc.configured) {
        const config = (await contract.methods.get_config().simulate({ from: NO_FROM })).result
        claimFpc.configHash = hashDecodedClaimFpcConfig(config as Record<string, unknown>)
      }
    } finally {
      await wallet.stop()
    }
  }
  return {
    entry,
    l1ChainId,
    node: {
      l1ChainId: info.l1ChainId,
      rollupVersion: String(info.rollupVersion),
      registry: info.l1ContractAddresses.registryAddress.toString(),
      rollup: info.l1ContractAddresses.rollupAddress.toString(),
    },
    pinnedAztec: { registry: String(aztecRegistry), rollup: String(aztecRollup) },
    bundledClasses: {
      claimFpc: await classIdOf(claimFpcArtifact),
      token: await classIdOf(tokenArtifact),
      broadcaster: await classIdOf(broadcasterArtifact),
    },
    instanceClasses: {
      l2Token: await instanceClass(entry.l2Token),
      l2SipaBroadcaster: await instanceClass(entry.l2SipaBroadcaster),
      claimFpc: instance?.currentContractClassId.toString(),
    },
    claimFpc,
    intended: { configHash: hashClaimFpcConfig(intended.config), domainOwnerPubKey },
    ...(check === "runtime"
      ? { accountService: await accountServiceFacts(accountServiceUrl) }
      : {}),
  }
}

export async function assertProfileCompatibility(
  input: ProfileCompatibilityInput,
): Promise<ProfileCompatibility> {
  const profile = configProfileSchema.parse(input.profile)
  const resolved = resolveWalletProfileDocument(profile, {
    expectedProfileId: input.profileId,
    network: input.network,
    source: "profile compatibility",
  })
  const facts = await gatherFacts(profile, resolved.version, input.check, input.nodeApiKey)
  assertCompatible(profile, facts, input.check)
  return {
    profileId: profile.profileId,
    versionId: resolved.versionId,
    portal: facts.entry.portal,
    configurationHash: facts.claimFpc.configHash,
  }
}
