/**
 * Shared collaborators for ClaimFPC-sponsored (`NO_FROM`) batches — the pieces every sponsored
 * leg needs regardless of the operation it wraps (paylink create/claim, withdraw): the sponsor
 * context shape, FPC registration, the ByClass witness for whitelist matching, and the
 * `authorize_intents` account call that authorizes delegated token spends inside the batch.
 */
import { computeSaltedInitializationHash } from "@aztec/stdlib/contract"
import type { ContractInstancePreimageWithAddress } from "@aztec/stdlib/contract"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractArtifact, FunctionCall } from "@aztec/stdlib/abi"
import { ContractService, DEFAULT_CONTRACTS } from "@obsidion/contracts"

import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { padIntentHashes } from "../feePaymentMethod/sponsoredCall.js"
import type { ClassWitnessInput } from "../feePaymentMethod/index.js"

/**
 * ClaimFPC sponsorship inputs for the `NO_FROM`, gasless legs. The account-entrypoint
 * (self-paid) methods take none of this; the sponsored methods wrap the SAME TEE-attested op in
 * a ClaimFPC batch instead of paying through the sender's account. Rate limiting is the FPC's
 * own SubscriptionNote (daily refill) — no client-managed state.
 */
export interface ClaimSponsorContext {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
}

/** Register the on-chain ClaimFPC instance in this PXE; returns the artifact for call building. */
export async function registerSponsorFpc(
  wallet: ObsidionWallet,
  sponsor: ClaimSponsorContext,
): Promise<ContractArtifact> {
  const instance = await wallet.node.getContract(sponsor.fpcAddress)
  if (!instance) throw new Error(`ClaimFPC not found on-chain at ${sponsor.fpcAddress}`)
  await wallet.registerContract(instance, sponsor.fpcArtifact)
  return sponsor.fpcArtifact
}

/** ByClass whitelist witness proving a call target derives from the whitelisted class. */
export async function contractClassWitness(
  instance: ContractInstancePreimageWithAddress,
): Promise<ClassWitnessInput> {
  return {
    classId: instance.originalContractClassId,
    saltedInitializationHash: await computeSaltedInitializationHash(instance),
    publicKeys: instance.publicKeys.toNoirStruct(),
  }
}

/** The `authorize_intents` account call + its class witness (for the sponsored batch). */
export async function buildAuthorizeIntentsCall(
  wallet: ObsidionWallet,
  contractService: ContractService,
  user: AztecAddress,
  intentHashes: Fr[],
): Promise<{ call: FunctionCall; classWitness: ClassWitnessInput }> {
  const accountArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionAccountAlpha,
  )
  const call = (
    await Contract.at(user, accountArtifact, wallet).methods.authorize_intents!(
      padIntentHashes(intentHashes),
    ).request()
  ).calls[0]!
  const instance = await wallet.pxe.getContractInstance(user)
  if (!instance) throw new Error("user account instance not registered in PXE")
  return { call, classWitness: await contractClassWitness(instance) }
}

/** Chain binding fields for authwit intent hashes. */
export async function chainInfoFields(
  wallet: ObsidionWallet,
): Promise<{ chainId: Fr; version: Fr }> {
  const info = await wallet.node.getNodeInfo()
  return { chainId: new Fr(info.l1ChainId), version: new Fr(info.rollupVersion) }
}
