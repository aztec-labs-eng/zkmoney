/**
 * A Vault's keys and address (Card System design 2.3, SH-SFR-18). Both the secret and the salt derive
 * from the account's master secret and the Vault's index, so a fresh device finds every Vault of an
 * account without a server (B-SFR-28). The labels are frozen: a change orphans every Vault made under
 * the old one.
 */
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  type ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec-labs/stdlib/contract"
import { deriveKeys, type PublicKeys } from "@aztec-labs/stdlib/keys"
import type { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"

// The Card System's domains (`packages/l2/src/domains.ts` of the card repo): "vault-secret" and
// "vault-salt". The wallet and the Card System compute the same keys, so these are frozen.
export const VAULT_SECRET_DOMAIN = 0x7661756c742d736563726574n
export const VAULT_SALT_DOMAIN = 0x7661756c742d73616c74n

/** The most Vault indexes the wallet derives for one account. Recovery stops at a gap, below this. */
export const MAX_VAULT_INDEXES = 64

/** What the Vault's constructor takes, canonical for a release (design 2.3). */
export interface VaultConfig {
  token: AztecAddress
  pca: AztecAddress
  registry: AztecAddress
  /** Token base units for one US cent. */
  unitsPerCent: bigint
}

export interface VaultKeyMaterial {
  index: number
  /** Seeds every key of the Vault. The Card System never gets it. */
  secretKey: Fr
  salt: Fr
  publicKeys: PublicKeys
  /** The three keys that let a PXE read and spend the Vault's notes. The Card System holds them. */
  privacyKeys: {
    masterNullifierHidingSecretKey: GrumpkinScalar
    masterIncomingViewingSecretKey: GrumpkinScalar
    masterOutgoingViewingSecretKey: GrumpkinScalar
    masterTaggingSecretKey: GrumpkinScalar
  }
}

function indexFr(index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_VAULT_INDEXES) {
    throw new Error(`vault index must be an integer from 0 to ${MAX_VAULT_INDEXES - 1}, got ${index}`)
  }
}

/** The keys of Vault `index` under the account's master secret. */
export async function deriveVaultKeys(masterSecret: Fr, index: number): Promise<VaultKeyMaterial> {
  indexFr(index)
  const [secretKey, salt] = await Promise.all([
    poseidon2Hash([VAULT_SECRET_DOMAIN, masterSecret, BigInt(index)]),
    poseidon2Hash([VAULT_SALT_DOMAIN, masterSecret, BigInt(index)]),
  ])
  const keys = await deriveKeys(secretKey)
  return {
    index,
    secretKey,
    salt,
    publicKeys: keys.publicKeys,
    privacyKeys: {
      masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey,
      masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey,
      masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey,
      masterTaggingSecretKey: keys.masterTaggingSecretKey,
    },
  }
}

/** The constructor arguments of a Vault, in the order of its `constructor`. */
export function vaultConstructorArgs(config: VaultConfig): [AztecAddress, AztecAddress, AztecAddress, bigint] {
  return [config.token, config.pca, config.registry, config.unitsPerCent]
}

/**
 * The Vault's instance: a universal deploy (deployer zero) of the artifact's class with the canonical
 * config, the Vault's own keys and its salt. Nothing else enters the address, so the wallet and the
 * Card System compute the same one (B-SFR-17).
 */
export function vaultInstance(
  artifact: ContractArtifact,
  config: VaultConfig,
  keys: Pick<VaultKeyMaterial, "salt" | "publicKeys">,
): Promise<ContractInstanceWithAddress> {
  return getContractInstanceFromInstantiationParams(artifact, {
    constructorArtifact: "constructor",
    constructorArgs: vaultConstructorArgs(config),
    salt: keys.salt,
    publicKeys: keys.publicKeys,
    deployer: AztecAddress.ZERO,
  })
}
