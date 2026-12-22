import { computeSaltedInitializationHash } from "@aztec-labs/stdlib/contract"
import type { ContractInstancePreimageWithAddress } from "@aztec-labs/stdlib/contract"
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact, FunctionCall } from "@aztec-labs/stdlib/abi"
import type { AuthWitness } from "@aztec-labs/stdlib/auth-witness"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
} from "@obsidion/contracts"

import { WalletError } from "@obsidion/core/errors"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { ChainInfo } from "@aztec-labs/entrypoints/interfaces"
import {
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../feePaymentMethod/claimFpc/sponsoredCall.js"
import type { AlphaAuthProvider } from "../../obsidion/alpha/auth/AlphaAuthProvider.js"
import {
  parseClaimFpcPolicyManifest,
  railByName,
  type ClaimFpcGateKind,
  type ClaimFpcGateWitness,
  type ClaimFpcPolicy,
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
} from "../../feePaymentMethod/index.js"

export interface ClaimSubscribeContext {
  gate: ClaimFpcGateWitness
}

export interface ClaimSponsorContext {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  railId: number
  gate: ClaimFpcGateKind
  policy: ClaimFpcPolicy
  subscribe?: ClaimSubscribeContext
  payer?: AztecAddress
}

const railsCache = new WeakMap<object, Promise<ClaimFpcRailPolicy[]>>()

export async function loadClaimFpcPolicy(
  contractService: ContractService,
  railName: string,
): Promise<{ rail: ClaimFpcRailPolicy; fpcAddress: AztecAddress | undefined }> {
  const { rails, fpcAddress } = await loadClaimFpcRails(contractService)
  return { rail: railByName(rails, railName), fpcAddress }
}

export async function loadClaimFpcMaxFeePerGas(contractService: ContractService): Promise<bigint> {
  const { rails } = await loadClaimFpcRails(contractService)
  return rails[0]!.policy.maxFeePerGas
}

async function loadClaimFpcRails(
  contractService: ContractService,
): Promise<{ rails: ClaimFpcRailPolicy[]; fpcAddress: AztecAddress | undefined }> {
  const { meta, address: fpcAddress } = await contractService.getContractRecord(
    DEFAULT_CONTRACTS.claimFpc,
  )
  const manifest = meta?.policyManifest
  if (!manifest || typeof manifest !== "object") {
    return { rails: await parseClaimFpcPolicyManifest(manifest), fpcAddress }
  }

  const cached = railsCache.get(manifest)
  if (cached) return { rails: await cached, fpcAddress }

  const rails = parseClaimFpcPolicyManifest(manifest).catch((error) => {
    railsCache.delete(manifest)
    throw error
  })
  railsCache.set(manifest, rails)
  return { rails: await rails, fpcAddress }
}

export async function loadClaimFpcPolicyAt(
  contractService: ContractService,
  railName: string,
  fpcAddress: string,
): Promise<{ rail: ClaimFpcRailPolicy; fpcAddress: AztecAddress | undefined }> {
  const wanted = fpcAddress.toLowerCase()
  const current = await loadClaimFpcPolicy(contractService, railName)
  if (current.fpcAddress?.toString().toLowerCase() === wanted) return current

  const { meta } = await contractService.getContractRecord(DEFAULT_CONTRACTS.claimFpc)
  const retired = Array.isArray(meta?.retired)
    ? (meta.retired as { address?: string; policyManifest?: unknown }[])
    : []
  const generation = retired.find((entry) => entry.address?.toLowerCase() === wanted)
  if (!generation?.address) {
    throw new Error(
      `this profile publishes no ClaimFPC at ${fpcAddress} — it names ` +
        `${current.fpcAddress?.toString() ?? "no current instance"} and ${retired.length} ` +
        "retired generation(s)",
    )
  }
  return {
    rail: railByName(await parseClaimFpcPolicyManifest(generation.policyManifest), railName),
    fpcAddress: AztecAddress.fromStringUnsafe(generation.address),
  }
}

export async function authorizeSponsoredBatch(
  wallet: ObsidionWallet,
  contractService: ContractService,
  _sponsor: ClaimSponsorContext,
  user: AztecAddress,
  authProvider: Pick<AlphaAuthProvider, "createAuthWit">,
  ownIntents: Fr[],
  chainInfo: ChainInfo,
  signal?: AbortSignal,
): Promise<{
  accountCall: { call: FunctionCall; classWitness: ClassWitnessInput }
  intentHashes: Fr[]
  combinedAuthWitness: AuthWitness
}> {
  const combinedAuthWitness = await authProvider.createAuthWit(
    await computeIntentsOnlyAuthWitHash(user, chainInfo, ownIntents),
    { signal },
  )
  const accountCall = await buildAccountBatchCall(wallet, contractService, user, ownIntents)
  return { accountCall, intentHashes: ownIntents, combinedAuthWitness }
}

export interface PreauthorizedIntents {
  intents: Fr[]
  witness?: AuthWitness
}

export class PreauthorizationMismatchError extends Error {
  constructor() {
    super("the send's intent is not one the earlier signature authorized")
    this.name = "PreauthorizationMismatchError"
  }
}

export async function signIntents(
  authProvider: Pick<AlphaAuthProvider, "createAuthWit">,
  user: AztecAddress,
  chainInfo: ChainInfo,
  intents: Fr[],
  signal?: AbortSignal,
): Promise<AuthWitness> {
  return authProvider.createAuthWit(await computeIntentsOnlyAuthWitHash(user, chainInfo, intents), {
    signal,
  })
}

export async function preauthorizedBatch(
  wallet: ObsidionWallet,
  contractService: ContractService,
  user: AztecAddress,
  own: Fr,
  pre: PreauthorizedIntents,
): Promise<{
  accountCall?: { call: FunctionCall; classWitness: ClassWitnessInput }
  intentHashes: Fr[]
  combinedAuthWitness?: AuthWitness
}> {
  if (!pre.intents.some((intent) => intent.equals(own))) throw new PreauthorizationMismatchError()
  if (!pre.witness) return { intentHashes: pre.intents }
  const accountCall = await buildAccountBatchCall(wallet, contractService, user, pre.intents)
  return { accountCall, intentHashes: pre.intents, combinedAuthWitness: pre.witness }
}

export function giftVoucherInteraction(
  wallet: ObsidionWallet,
  sponsor: ClaimSponsorContext,
  from: AztecAddress,
  recipient: AztecAddress,
  toRailId: number,
): ContractFunctionInteraction {
  return Contract.at(sponsor.fpcAddress, sponsor.fpcArtifact, wallet).methods.gift_voucher!(
    from,
    sponsor.railId,
    recipient,
    toRailId,
  )
}

export async function registerSponsorFpc(
  wallet: ObsidionWallet,
  sponsor: ClaimSponsorContext,
): Promise<ContractArtifact> {
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, sponsor.fpcAddress, () =>
    Promise.resolve(sponsor.fpcArtifact),
  )
  await wallet.registerSender(sponsor.fpcAddress)
  return sponsor.fpcArtifact
}

export async function contractClassWitness(
  instance: ContractInstancePreimageWithAddress,
): Promise<ClassWitnessInput> {
  return {
    classId: instance.originalContractClassId,
    saltedInitializationHash: await computeSaltedInitializationHash(instance),
    publicKeys: instance.publicKeys.toNoirStruct(),
  }
}

export async function buildAccountBatchCall(
  wallet: ObsidionWallet,
  contractService: ContractService,
  user: AztecAddress,
  intentHashes: Fr[],
): Promise<{ call: FunctionCall; classWitness: ClassWitnessInput }> {
  const instance = await wallet.pxe.getContractInstance(user)
  if (!instance)
    throw new WalletError("contract.missing", "user account instance not registered in PXE")
  const accountArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionAccountAlpha,
    user,
  )
  const methods = Contract.at(user, accountArtifact, wallet).methods
  const interaction = methods.authorize_intents!(padIntentHashes(intentHashes))
  const call = (await interaction.request()).calls[0]!
  return { call, classWitness: await contractClassWitness(instance) }
}

export async function hasClaimFpcSubscription(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
  railId: number,
): Promise<boolean> {
  const contract = Contract.at(fpcAddress, fpcArtifact, wallet)
  const sim = await contract.methods.has_subscription!(user, railId).simulate({ from: user })
  return Boolean(sim.result)
}

export async function claimFpcSubscriptionUses(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
  railId: number,
): Promise<number> {
  const contract = Contract.at(fpcAddress, fpcArtifact, wallet)
  const sim = await contract.methods.get_subscription_uses!(user, railId).simulate({ from: user })
  return Number(sim.result)
}

export async function linkChainInfo(
  wallet: ObsidionWallet,
): Promise<{ chainId: number; rollupVersion: number }> {
  const { l1ChainId, rollupVersion } = await wallet.getNodeIdentity()
  return { chainId: Number(l1ChainId), rollupVersion: Number(rollupVersion) }
}

export function chainInfoFields(wallet: ObsidionWallet): Promise<ChainInfo> {
  return wallet.getChainInfo()
}
