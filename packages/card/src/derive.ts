// Where a Vault lives: its keys and address come from the account secret and an index (design 3.1, B-SFR-28).
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import {
  poseidon2Hash,
  poseidon2HashWithSeparator,
} from "@aztec-labs/foundation/crypto/poseidon"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import { keyArg, type P256PublicKey } from "./p256.js"

export const DOMAIN_VAULT_SECRET = 0x76736563 // "vsec"
export const DOMAIN_VAULT_SALT = 0x7673616c // "vsal"
export const DOMAIN_RECOVERY = 0x72656376 // "recv"

/** The fixed addresses and constants of one Card System program. */
export type ProgramConfig = {
  token: AztecAddress
  registry: AztecAddress
  pca: AztecAddress
  unitsPerCent: bigint
  /** The token's largest single transfer in units. */
  maxTransferUnits: bigint
  /** The Card System's L2 account, registered as a note sender so this PXE sees the Vault's change notes. */
  cardSystemSender?: AztecAddress
}

export type VaultKeys = {
  index: number
  secretKey: Fr
  salt: Fr
  recoverySecret: Fr
  recoveryHash: Fr
}

/** Each Vault's secret, salt and recovery secret derive from the account secret and an index. */
export async function vaultKeysOf(accountSecret: Fr, index: number): Promise<VaultKeys> {
  const i = new Fr(BigInt(index))
  const secretKey = await poseidon2HashWithSeparator([accountSecret, i], DOMAIN_VAULT_SECRET)
  const salt = await poseidon2HashWithSeparator([accountSecret, i], DOMAIN_VAULT_SALT)
  const recoverySecret = await poseidon2HashWithSeparator([accountSecret, i], DOMAIN_RECOVERY)
  const recoveryHash = await poseidon2Hash([recoverySecret])
  return { index, secretKey, salt, recoverySecret, recoveryHash }
}

/** The constructor arguments of a Vault. They hold no controller, so the address needs only the account secret. */
export function vaultArgs(cfg: ProgramConfig, keys: VaultKeys) {
  return [cfg.pca, cfg.registry, cfg.token, cfg.unitsPerCent, cfg.maxTransferUnits, keys.recoveryHash]
}

export async function vaultInstance(cfg: ProgramConfig, keys: VaultKeys, artifact: ContractArtifact) {
  const { publicKeys } = await deriveKeys(keys.secretKey)
  return getContractInstanceFromInstantiationParams(artifact, {
    constructorArgs: vaultArgs(cfg, keys),
    constructorArtifact: "constructor",
    salt: keys.salt,
    publicKeys,
    deployer: AztecAddress.ZERO,
  })
}

export type { P256PublicKey }
export { keyArg }
