import { NO_FROM } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { getFeeJuiceBalance } from "@aztec/aztec.js/utils"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { EmbeddedWallet } from "@aztec/wallets/embedded"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { createPublicClient, http, getContractAddress, type Hex } from "viem"
import { configProfileSchema, resolveWalletProfileDocument } from "@obsidion/config-client"
import {
  ClaimFPCContract,
  DEFAULT_CONTRACTS,
  createNode,
  getHardcodedArtifact,
  getSipaBroadcasterArtifact,
} from "@obsidion/sdk"
import {
  buildClaimFpcConfig,
  assertClaimFpcConfigMatches,
  hashClaimFpcConfig,
  resolveClaimFpcPerCallPins,
} from "./claimFpcConfig.js"
import { validateFactoryOnChain } from "./accountFactory.js"
import { assertDesiredFrontendInput } from "./desiredInput.js"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface DesiredFrontendInput {
  check?: "prepare" | "runtime"
  profile: unknown
  profileId: string
  versionId: string
  profileSha256: string
  accountSchema: string
  accountServiceUrl: string
  tuple: OxideEnvTuple
  domainOwnerPublicKey: Hex
  claimFpc: { classId: string; address: string }
  l2Classes: { token: string; broadcaster: string }
  registrationOwner: string
  nodeUrl: string
  registryAddress: string
  rollupAddress: string
  nodeApiKey?: string
  l1RpcUrl: string
}

export async function prepareDesiredFrontend(input: DesiredFrontendInput) {
  assertDesiredFrontendInput(input)
  const profile = configProfileSchema.parse(input.profile)
  const resolved = resolveWalletProfileDocument(profile, {
    expectedProfileId: input.profileId,
    network: "testnet",
    source: "desired deployment",
  })
  if (
    profile.current !== input.versionId ||
    resolved.version.accountServiceUrl.replace(/\/$/, "") !== input.accountServiceUrl ||
    resolved.version.nodeUrl !== input.nodeUrl ||
    resolved.version.oxide?.portal.toLowerCase() !== input.tuple.portal.toLowerCase()
  ) {
    throw new Error("The profile does not select the desired Oxide deployment")
  }
  const pin = resolved.version.contracts.claimFpc
  if (
    !pin?.address ||
    !("classId" in pin) ||
    pin.address.toLowerCase() !== input.claimFpc.address.toLowerCase() ||
    pin.classId?.toLowerCase() !== input.claimFpc.classId.toLowerCase()
  ) {
    throw new Error("The profile ClaimFPC differs from the desired beneficiary")
  }
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
  if (
    (await getContractClassFromArtifact(artifact)).id.toString().toLowerCase() !==
    input.claimFpc.classId.toLowerCase()
  ) {
    throw new Error("The frontend artifact differs from the desired ClaimFPC class")
  }
  const l1 = createPublicClient({ transport: http(input.l1RpcUrl) })
  const chainId = await l1.getChainId()
  const frontendL1 = createPublicClient({ transport: http(resolved.version.l1RpcUrl) })
  if ((await frontendL1.getChainId()) !== chainId)
    throw new Error("The frontend L1 RPC selects another chain")
  if (chainId !== profile.shared.l1ChainId) {
    throw new Error("The profile and RPC chains differ")
  }
  const tokenArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)
  const broadcasterArtifact = await getSipaBroadcasterArtifact()
  if (
    (await getContractClassFromArtifact(tokenArtifact)).id.toString() !== input.l2Classes.token ||
    (await getContractClassFromArtifact(broadcasterArtifact)).id.toString() !==
      input.l2Classes.broadcaster
  ) {
    throw new Error("The frontend L2 artifacts differ from the desired Oxide classes")
  }
  const tuple = input.tuple
  const factory = tuple.accountFactory as Hex
  const intended = await buildClaimFpcConfig({
    l1,
    chainId,
    registry: tuple.registry as Hex,
    namePortal: tuple.namePortal as Hex,
    factory,
    implementation: getContractAddress({ from: factory, nonce: 1n }),
    domainOwnerPubKey: input.domainOwnerPublicKey,
    claimFpcArtifact: artifact,
    surface: {
      ...resolveClaimFpcPerCallPins(tuple),
      artifacts: {
        token: tokenArtifact,
        paylinkDirect: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect),
        paylinkEmail: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail),
        account: await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlpha),
        sipaBroadcaster: broadcasterArtifact,
      },
    },
  })
  const expectedHash = hashClaimFpcConfig(intended.config)
  if (pin.meta?.configHash !== expectedHash) {
    throw new Error("The profile ClaimFPC configuration does not support the desired deployment")
  }
  const node = createNode(input.nodeUrl, input.nodeApiKey)
  const info = await node.getNodeInfo()
  if (
    info.l1ChainId !== chainId ||
    String(info.rollupVersion) !== profile.shared.rollupVersion ||
    info.l1ContractAddresses.registryAddress.toString().toLowerCase() !==
      input.registryAddress.toLowerCase() ||
    info.l1ContractAddresses.rollupAddress.toString().toLowerCase() !==
      input.rollupAddress.toLowerCase()
  ) {
    throw new Error("The profile and Aztec node networks differ")
  }
  const address = AztecAddress.fromStringUnsafe(input.claimFpc.address)
  const result = {
    claimFpc: address.toString(),
    classId: input.claimFpc.classId,
    configurationHash: expectedHash,
    chainId,
    rollupVersion: String(info.rollupVersion),
  }
  return { result, artifact, intended, node, address, l1, frontendL1, factory, resolved }
}

export async function inspectDesiredFrontend(input: DesiredFrontendInput) {
  const { result, artifact, intended, node, address, l1, frontendL1, factory, resolved } =
    await prepareDesiredFrontend(input)
  if (input.check === "prepare") return result
  const chainId = result.chainId
  const domainResponse = await fetch(
    new URL("domain/info", resolved.version.accountServiceUrl.replace(/\/?$/, "/")),
    { signal: AbortSignal.timeout(30000), cache: "no-store" },
  )
  if (!domainResponse.ok) throw new Error("The account service identity is unavailable")
  const domain = await domainResponse.json()
  if (
    domain.domainOwner?.toLowerCase() !== input.registrationOwner.toLowerCase() ||
    domain.domainOwnerPubKey?.toLowerCase() !== input.domainOwnerPublicKey.toLowerCase() ||
    domain.registry?.toLowerCase() !== input.tuple.registry?.toLowerCase() ||
    String(domain.chainId) !== String(chainId)
  ) {
    throw new Error("The account service differs from the desired registration authority")
  }
  const healthResponse = await fetch(new URL("health", input.accountServiceUrl + "/"), {
    signal: AbortSignal.timeout(30000),
    cache: "no-store",
  })
  if (!healthResponse.ok) throw new Error("The generation account API is unavailable")
  const health = await healthResponse.json()
  const deployment = health.deployment
  if (
    health.testMode !== true ||
    !deployment ||
    deployment.profileId !== input.profileId ||
    deployment.versionId !== input.versionId ||
    deployment.profileSha256 !== input.profileSha256 ||
    deployment.schema !== input.accountSchema ||
    String(deployment.chainId) !== String(chainId) ||
    deployment.registry?.toLowerCase() !== input.tuple.registry?.toLowerCase() ||
    deployment.registrationController?.toLowerCase() !==
      input.tuple.registrationController?.toLowerCase() ||
    deployment.accountFactory?.toLowerCase() !== input.tuple.accountFactory?.toLowerCase()
  ) {
    throw new Error("The generation account API differs from its reviewed deployment identity")
  }
  await validateFactoryOnChain(l1, factory, chainId)
  await validateFactoryOnChain(frontendL1, factory, chainId)
  const instance = await node.getContract(address)
  if (
    !instance ||
    !instance.currentContractClassId.equals(Fr.fromHexString(input.claimFpc.classId))
  ) {
    throw new Error("The ClaimFPC instance is absent or has another class")
  }
  if ((await getFeeJuiceBalance(address, node)) === 0n) {
    throw new Error("The existing ClaimFPC needs fee juice before deployment")
  }
  const wallet = await EmbeddedWallet.create(node, { ephemeral: true })
  try {
    await wallet.registerContract(instance, artifact)
    const contract = ClaimFPCContract.at(address, artifact, wallet)
    if (!(await contract.methods.is_configured().simulate({ from: NO_FROM })).result) {
      throw new Error("ClaimFPC must be configured before deploying Oxide")
    }
    const actual = (await contract.methods.get_config().simulate({ from: NO_FROM })).result
    assertClaimFpcConfigMatches(
      intended.config as unknown as Record<string, unknown>,
      actual as Record<string, unknown>,
      address,
    )
    return result
  } finally {
    await wallet.stop()
  }
}
