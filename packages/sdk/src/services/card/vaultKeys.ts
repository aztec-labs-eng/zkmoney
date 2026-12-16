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
import { secp256k1 } from "@noble/curves/secp256k1"
import type { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"

// The Card System's domains (`packages/l2/src/domains.ts` of the card repo): "vault-secret" and
// "vault-salt". The wallet and the Card System compute the same keys, so these are frozen.
export const VAULT_SECRET_DOMAIN = 0x7661756c742d736563726574n
export const VAULT_SALT_DOMAIN = 0x7661756c742d73616c74n
export const VAULT_RECOVERY_DOMAIN = 0x7661756c742d7265636f76657279n
const K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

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
  /**
   * The k1 recovery key of the Vault (DP-8): its public key is in the constructor, and the secret key signs
   * `recover_controller`. The Card System gets only the public key.
   */
  recovery: { secretKey: Uint8Array; publicKey: { x: bigint; y: bigint } }
  publicKeys: PublicKeys
  /** The three keys that let a PXE read and spend the Vault's notes. The Card System holds them. */
  privacyKeys: {
    masterNullifierHidingSecretKey: GrumpkinScalar
    masterIncomingViewingSecretKey: GrumpkinScalar
    masterOutgoingViewingSecretKey: GrumpkinScalar
    masterTaggingSecretKey: GrumpkinScalar
    /** Public points that the Card System PXE needs, with the secret keys, to register the Vault. */
    masterMessageSigningPublicKey: { toString(): string }
    masterFallbackPublicKey: { toString(): string }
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
  const recoveryHash = await poseidon2Hash([VAULT_RECOVERY_DOMAIN, masterSecret, BigInt(index)])
  const scalar = (recoveryHash.toBigInt() % (K1_ORDER - 1n)) + 1n
  const recoverySecret = Uint8Array.from(Buffer.from(scalar.toString(16).padStart(64, "0"), "hex"))
  const point = secp256k1.ProjectivePoint.fromPrivateKey(recoverySecret).toAffine()
  return {
    index,
    secretKey,
    salt,
    recovery: { secretKey: recoverySecret, publicKey: { x: point.x, y: point.y } },
    publicKeys: keys.publicKeys,
    privacyKeys: {
      masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey,
      masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey,
      masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey,
      masterTaggingSecretKey: keys.masterTaggingSecretKey,
      masterMessageSigningPublicKey: keys.masterMessageSigningPublicKey,
      masterFallbackPublicKey: keys.masterFallbackPublicKey,
    },
  }
}

/** A k1 public key as the contract's `KeyEntry`: each coordinate as `[hi, lo]` 128-bit halves. */
export function keyEntryArg(key: { x: bigint; y: bigint }, enabled = true) {
  const mask = (1n << 128n) - 1n
  return { x: [key.x >> 128n, key.x & mask], y: [key.y >> 128n, key.y & mask], enabled }
}

/** The constructor arguments of a Vault, in the order of its `constructor`. */
export function vaultConstructorArgs(config: VaultConfig, recovery: { x: bigint; y: bigint }) {
  return [config.token, config.pca, config.registry, config.unitsPerCent, keyEntryArg(recovery)]
}

/**
 * The Vault's instance: a universal deploy (deployer zero) of the artifact's class with the canonical
 * config, the Vault's own keys and its salt. Nothing else enters the address, so the wallet and the
 * Card System compute the same one (B-SFR-17).
 */
export function vaultInstance(
  artifact: ContractArtifact,
  config: VaultConfig,
  keys: Pick<VaultKeyMaterial, "salt" | "publicKeys" | "recovery">,
): Promise<ContractInstanceWithAddress> {
  return getContractInstanceFromInstantiationParams(artifact, {
    constructorArtifact: "constructor",
    constructorArgs: vaultConstructorArgs(config, keys.recovery.publicKey),
    salt: keys.salt,
    publicKeys: keys.publicKeys,
    deployer: AztecAddress.ZERO,
  })
}
