import { NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Contract } from "@aztec/aztec.js/contracts"
import { EmbeddedWallet } from "@aztec/wallets/embedded"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { getFeeJuiceBalance } from "@aztec/aztec.js/utils"
import { createPublicClient, http } from "viem"
import { configProfileSchema, isSupportedVersion, isL2ContractEntry } from "@obsidion/config-client"
import {
  createClassArtifactResolver,
  claimFpcCatalogAddresses,
  getHardcodedArtifact,
  getSipaBroadcasterArtifact,
  resolveInstanceArtifact,
  DEFAULT_CONTRACTS,
  createNode,
  type ContractName,
} from "@obsidion/sdk"
import type { ClassArtifactCatalog } from "@obsidion/contracts"
import { hashDecodedClaimFpcConfig } from "./claimFpcConfig.js"
import { ADMIN_ACCOUNT_ARTIFACT } from "./manifestSlice.js"
import { validateFactoryOnChain } from "./accountFactory.js"

export async function inspectCanonicalCompatibility(
  input: {
    profile: unknown
    artifacts: ClassArtifactCatalog
    portal: string
    manifestUrl: string
    profileId: string
    network: string
    nodeUrl?: string
    nodeApiKey?: string
  },
  artifactFetch: typeof fetch = fetch,
) {
  const profile = configProfileSchema.parse(input.profile)
  if (profile.profileId !== input.profileId || profile.network !== input.network)
    throw new Error("The profile is not the selected canonical target's profile")
  const resolveArtifact = createClassArtifactResolver(input.artifacts, artifactFetch)
  const nodeFor = (url: string) => {
    if (input.nodeApiKey && url !== input.nodeUrl)
      throw new Error("Historical node differs from the authorized URL")
    return createNode(url, input.nodeApiKey)
  }
  const classes = new Set<string>()
  const instances = new Set<string>()
  const privateAdminAccounts = new Set<string>()
  const adminClass = (await getContractClassFromArtifact(ADMIN_ACCOUNT_ARTIFACT)).id.toString()
  for (const version of Object.values(profile.versions)) {
    if (!isSupportedVersion(version))
      throw new Error("Canonical history contains an unsupported version")
    const node = nodeFor(version.nodeUrl)
    const info = await node.getNodeInfo()
    if (
      info.l1ChainId !== profile.shared.l1ChainId ||
      String(info.rollupVersion) !== profile.shared.rollupVersion
    )
      throw new Error("A historical profile selects another network")
    for (const [name, pin] of Object.entries(version.contracts)) {
      if (!isL2ContractEntry(pin)) continue
      if (!classes.has(pin.classId)) {
        let bundled
        try {
          bundled =
            name === "adminAccount"
              ? ADMIN_ACCOUNT_ARTIFACT
              : await getHardcodedArtifact(name as ContractName)
        } catch {
          /* The catalog must supply non-bundled classes. */
        }
        if (!bundled || (await getContractClassFromArtifact(bundled)).id.toString() !== pin.classId)
          await resolveArtifact(pin.classId)
        classes.add(pin.classId)
      }
      if (name === "claimFpc") {
        for (const address of claimFpcCatalogAddresses(
          pin.address ? AztecAddress.fromStringUnsafe(pin.address) : undefined,
          pin.meta,
        )) {
          const artifact = await resolveInstanceArtifact(
            node,
            AztecAddress.fromStringUnsafe(address),
            () => getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
            resolveArtifact,
          )
          classes.add((await getContractClassFromArtifact(artifact)).id.toString())
        }
      }
      if (pin.address && !instances.has(pin.address)) {
        const instance = await node.getContract(AztecAddress.fromStringUnsafe(pin.address))
        if (!instance && name === "adminAccount" && pin.classId === adminClass) {
          privateAdminAccounts.add(pin.address)
          continue
        }
        if (!instance || instance.currentContractClassId.toString() !== pin.classId)
          throw new Error(`Historical ${name} instance has another class`)
        instances.add(pin.address)
      }
    }
  }
  const version = profile.versions[profile.current]
  if (
    !isSupportedVersion(version) ||
    version.oxide.portal.toLowerCase() !== input.portal.toLowerCase() ||
    version.oxide.manifestUrl !== input.manifestUrl
  )
    throw new Error("Canonical profile selects another Oxide deployment")
  const response = await fetch(input.manifestUrl, {
    signal: AbortSignal.timeout(30000),
    redirect: "error",
  })
  if (!response.ok) throw new Error("Canonical Oxide manifest is unavailable")
  const manifest = await response.json()
  const tuple = manifest.deployments.find(
    (entry: { portal: string }) => entry.portal.toLowerCase() === input.portal.toLowerCase(),
  )
  if (!tuple) throw new Error("Canonical Oxide deployment is absent")
  const currentNode = nodeFor(version.nodeUrl)
  for (const entry of manifest.deployments) {
    if (
      entry.chainId !== String(profile.shared.l1ChainId) ||
      entry.rollupVersion !== profile.shared.rollupVersion
    )
      continue
    for (const [key, fallback] of [
      ["l2Token", () => getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)],
      ["l2SipaBroadcaster", getSipaBroadcasterArtifact],
      ["fpcBeneficiary", () => getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)],
    ] as const) {
      const address = AztecAddress.fromStringUnsafe(entry[key])
      const artifact = await resolveInstanceArtifact(
        currentNode,
        address,
        fallback,
        resolveArtifact,
      )
      classes.add((await getContractClassFromArtifact(artifact)).id.toString())
      instances.add(address.toString())
    }
  }
  const l1 = createPublicClient({ transport: http(version.l1RpcUrl) })
  if ((await l1.getChainId()) !== profile.shared.l1ChainId)
    throw new Error("Canonical L1 RPC chain differs")
  await validateFactoryOnChain(l1, tuple.accountFactory, profile.shared.l1ChainId)
  const pin = version.contracts.claimFpc
  if (
    !pin ||
    !isL2ContractEntry(pin) ||
    !pin.address ||
    pin.address.toLowerCase() !== tuple.fpcBeneficiary.toLowerCase()
  )
    throw new Error("Canonical ClaimFPC beneficiary differs")
  const node = nodeFor(version.nodeUrl)
  const address = AztecAddress.fromStringUnsafe(pin.address)
  const instance = await node.getContract(address)
  if (!instance || instance.currentContractClassId.toString() !== pin.classId)
    throw new Error("Canonical ClaimFPC class differs")
  let artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
  if ((await getContractClassFromArtifact(artifact)).id.toString() !== pin.classId)
    artifact = await resolveArtifact(pin.classId)
  const wallet = await EmbeddedWallet.create(node, { ephemeral: true })
  try {
    await wallet.registerContract(instance, artifact)
    const contract = Contract.at(address, artifact, wallet)
    if (!(await contract.methods.is_configured!().simulate({ from: NO_FROM })).result)
      throw new Error("Canonical ClaimFPC is not configured")
    const config = (await contract.methods.get_config!().simulate({ from: NO_FROM })).result
    const configurationHash = hashDecodedClaimFpcConfig(config)
    if (configurationHash !== pin.meta?.configHash)
      throw new Error("Canonical ClaimFPC configuration differs from the existing profile")
    if ((await getFeeJuiceBalance(address, node)) === 0n)
      throw new Error("Canonical ClaimFPC has no fee juice")
    return {
      profileId: profile.profileId,
      versionId: profile.current,
      configurationHash,
      privateAdminAccounts: [...privateAdminAccounts].sort(),
      classes: [...classes].sort(),
      instances: [...instances].sort(),
    }
  } finally {
    await wallet.stop()
  }
}
