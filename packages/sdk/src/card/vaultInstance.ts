/** The Vault contract: its pinned artifact, loaded on first use, and its instance from the MSK. */
import { type ContractArtifact, loadContractArtifact } from "@aztec-labs/aztec.js/abi"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/aztec.js/contracts"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { vaultSecrets } from "./cardKeys.js"

let artifact: Promise<ContractArtifact> | undefined

/**
 * The Vault artifact, from a separate chunk that only the card screens fetch. `artifact/` holds the
 * pin: the Card System commit it was built from.
 */
export function loadVaultArtifact(): Promise<ContractArtifact> {
  artifact ??= import("./artifact/vault-Vault.json", { with: { type: "json" } }).then((json) =>
    loadContractArtifact(json.default as unknown as Parameters<typeof loadContractArtifact>[0]),
  )
  artifact.catch(() => {
    artifact = undefined
  })
  return artifact
}

/**
 * The Vault instance of a secret key and salt. It has no initializer and no deployer, so the MSK
 * alone gives its address: a new device finds the Vault with no help from a server.
 */
export async function vaultInstance(
  secretKey: Fr,
  salt: Fr,
  vault?: ContractArtifact,
): Promise<ContractInstanceWithAddress> {
  const { publicKeys } = await deriveKeys(secretKey)
  return getContractInstanceFromInstantiationParams(vault ?? (await loadVaultArtifact()), {
    salt,
    publicKeys,
    deployer: AztecAddress.ZERO,
    skipArgsDecoding: true,
  } as Parameters<typeof getContractInstanceFromInstantiationParams>[1])
}

/** Vault `index` of an account: its secrets and its instance. */
export async function vaultOfAccount(msk: Fr, index: number) {
  const { secretKey, salt } = await vaultSecrets(msk, index)
  return { index, secretKey, salt, instance: await vaultInstance(secretKey, salt) }
}
