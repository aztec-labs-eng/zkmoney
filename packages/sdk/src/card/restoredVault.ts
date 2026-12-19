import { Contract } from "@aztec-labs/aztec.js/contracts"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"
import type { ContractService } from "@obsidion/contracts"
import { computeContractAddressFromInstance } from "@aztec-labs/stdlib/contract"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { cardConfigurationHashes, type CardVaultConfig } from "./configuration.js"
import { openCardVault } from "./vault.js"

/** The registration/discovery record must restore these exact inputs before monetary actions. */
export interface RestoredCardVaultDescriptor {
  address: AztecAddress
  classId: Fr
  programConfigHash: Fr
  config: CardVaultConfig
  secret: Fr
}

/** Uses the existing pinned class catalog and wallet registration. No sample artifacts or keys apply. */
export async function restoreCardVault(
  wallet: BaseWallet,
  contracts: Pick<ContractService, "getArtifactForClass">,
  node: Pick<AztecNode, "getContract">,
  descriptor: RestoredCardVaultDescriptor,
) {
  const { config } = descriptor
  const hashes = await cardConfigurationHashes(config)
  if (
    !hashes.program.equals(descriptor.programConfigHash) ||
    !config.program.vault_class.equals(descriptor.classId)
  )
    throw new Error("card_configuration_commitment_mismatch")
  const instance = await node.getContract(descriptor.address)
  if (
    !instance ||
    !(await computeContractAddressFromInstance(instance)).equals(descriptor.address) ||
    !instance.originalContractClassId.equals(descriptor.classId) ||
    !instance.currentContractClassId.equals(descriptor.classId) ||
    !instance.immutablesHash.equals(hashes.vault)
  )
    throw new Error("card_vault_instance_mismatch")
  const derived = await deriveKeys(descriptor.secret)
  if (!instance.publicKeys.toBuffer().equals(derived.publicKeys.toBuffer()))
    throw new Error("card_vault_privacy_keys_mismatch")
  const artifact = await contracts.getArtifactForClass(descriptor.classId.toString())
  const vault = await openCardVault(wallet, descriptor.address, artifact, descriptor.classId)
  const dependencies = [
    [config.buffer, config.program.buffer_class],
    [config.program.token, config.program.token_class],
    [config.program.record_registry, config.program.record_registry_class],
    [config.program.cosigner_registry, config.program.cosigner_registry_class],
    [config.program.credential_verifier, config.program.credential_verifier_class],
  ] as const
  const registered = await Promise.all(
    dependencies.map(async ([address, classId]) => {
      const current = await node.getContract(address)
      if (
        !current ||
        !(await computeContractAddressFromInstance(current)).equals(address) ||
        !current.originalContractClassId.equals(classId) ||
        !current.currentContractClassId.equals(classId) ||
        (address.equals(config.buffer) && !current.immutablesHash.equals(hashes.program))
      )
        throw new Error("card_dependency_instance_mismatch")
      return {
        instance: current,
        artifact: await contracts.getArtifactForClass(classId.toString()),
      }
    }),
  )
  await wallet.registerContract(instance, artifact, descriptor.secret)
  for (const dependency of registered)
    await wallet.registerContract(dependency.instance, dependency.artifact)
  const contract = Contract.at(descriptor.address, artifact, wallet)
  if (!contract.methods.store_immutables) throw new Error("card_configuration_store_unavailable")
  await contract.methods.store_immutables(config).simulate({ from: NO_FROM })
  return { vault, contract, config, programConfigHash: hashes.program }
}
