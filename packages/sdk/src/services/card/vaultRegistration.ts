import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import {
  registerPaylinkContractWithKeys,
  type PaylinkKeyMaterial,
} from "../paylink/escrow/paylinkKeys.js"
import type { VaultKeyMaterial } from "./vaultKeys.js"

/** A Vault's key material as the PXE's key registration takes it. */
export function vaultKeyRegistration(keys: VaultKeyMaterial): PaylinkKeyMaterial {
  return {
    publicKeys: keys.publicKeys,
    secretKey: keys.secretKey,
    fallbackKeyHash: keys.publicKeys.fbpkMHash,
  }
}

/**
 * Gives the PXE the Vault: its class, its instance, its keys, and the Card System's L2 account as a
 * note sender. The Vault is its own sender too, as paylink escrows are. Without the Card System as a
 * sender, the PXE never sees the change notes that the Card System's payments leave in the Vault.
 * Registering twice is harmless.
 */
export async function registerVault(args: {
  wallet: ObsidionWallet
  instance: ContractInstanceWithAddress
  artifact: ContractArtifact
  keys: VaultKeyMaterial
  cardSystem: AztecAddress
}): Promise<void> {
  const { wallet, instance, artifact, keys, cardSystem } = args
  await registerPaylinkContractWithKeys({
    wallet,
    instance,
    artifact,
    keyMaterial: vaultKeyRegistration(keys),
  })
  await wallet.registerSender(instance.address)
  await wallet.registerSender(cardSystem)
}
