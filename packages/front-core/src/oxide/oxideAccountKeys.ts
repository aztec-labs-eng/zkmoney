/**
 * Deterministic a1 key derivation from the wallet master secret, byte-identical to
 * oxide's `account_keys.ts`. Reproducibility is load-bearing: a crash between
 * `/bundler/bootstrap` and `userSignup` must re-derive the SAME bootstrap EOA (so
 * the predicted L1 account is unchanged and bootstrap 409-resumes) rather than mint
 * a second account and burn a second bundler-funded bootstrap.
 *
 * The R1 key is NOT derived here — it is the device's real persisted passkey public
 * key (a derived software R1 would fail OxideAccount validation when the passkey
 * later signs). Only the secp256k1 bootstrap + stealth keys are derived.
 */

import {
  type Address,
  type Hex,
  type PrivateKeyAccount,
  bytesToHex,
  concat,
  hexToBytes,
  keccak256,
  toBytes,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { secp256k1 } from "@noble/curves/secp256k1"
import { OXIDE_L1_BOOTSTRAP_KEY_LABEL } from "@obsidion/core/constants"

import { accountPersonalSignHash, predictAccountAddressLocally } from "@oxide/l1-contracts"

import { consentDigest } from "./oxideRegistrationData"

/** Aztec `Fr` (or any field element); only `.toString()` (0x-hex) is used, matching oxide. */
export interface FieldLike {
  toString(): string
}

/** oxide `K1Point` — uncompressed secp256k1 point coordinates. */
export interface K1Point {
  x: bigint
  y: bigint
}

/** 0x-prefixed left-padded 32-byte hex of a scalar / curve coordinate. Mirrors oxide `bytes32`. */
export function bytes32(value: bigint): Hex {
  return `0x${value.toString(16).padStart(64, "0")}`
}

/**
 * Domain-separated scalar `keccak256(secretHex ‖ utf8(label)) mod order`, floored to
 * 1. Same secret + label always yields the same scalar.
 */
function deriveScalar(masterSecret: FieldLike, label: string, order: bigint): bigint {
  const secretHex = masterSecret.toString()
  // Registration derived from the Fr's 0x-hex form; any other stringification
  // (a bigint's decimal digits are still valid hex chars!) would silently
  // derive a DIFFERENT key. Fail loud instead.
  if (!/^0x[0-9a-fA-F]+$/.test(secretHex)) {
    throw new Error(
      `deriveScalar: input.toString() must be 0x-hex, got "${secretHex.slice(0, 12)}…"`,
    )
  }
  const scalar = BigInt(keccak256(concat([secretHex as Hex, bytesToHex(toBytes(label))]))) % order
  return scalar === 0n ? 1n : scalar
}

/** The secp256k1 bootstrap EOA that owns the L1 account before the R1 handover and signs the upgrade digest. */
export function deriveBootstrapKey(masterSecret: FieldLike): PrivateKeyAccount {
  return privateKeyToAccount(
    bytes32(deriveScalar(masterSecret, OXIDE_L1_BOOTSTRAP_KEY_LABEL, secp256k1.CURVE.n)),
  )
}

/**
 * The registration consent signature: the owner's bootstrap key signs `consentDigest` over the
 * identity record, the chain, the AccountMetadataRegistry, and the settling SIPA
 * (registration-fee.md §SIPA). The controller recovers this key and requires
 * `FACTORY.predictAccountAddress(key) == owner`, so the identity a relayer submits is the one the
 * owner consented to.
 *
 * `sipa` must be the address the payer was sent to: the controller checks it against its own
 * caller, so a consent signed for one clone cannot settle from another.
 *
 * `accountMetadataRegistry` is the live `NameRegistry.accountMetadataRegistry()` — see
 * {@link ./oxideRegistrationData.consentDigest} for why it must be read on chain.
 *
 * The controller checks consent through `IERC1271(owner).isValidSignature`, so the bootstrap key
 * signs the account's ERC-7739 PersonalSign wrapper around the digest rather than the digest itself.
 * Deterministic in the inputs, so a resumed flow re-signs the identical bytes. `bootstrap` travels
 * with the signature because the registration proofs carry it for the account to recover against.
 */
/**
 * The user's L1 OxideAccount — what `factory` deploys for the master secret's bootstrap key, and
 * what a SIPA's recovery commitment binds to. Pure create2 prediction, so no RPC.
 */
export function deriveOxideAccountAddress(masterSecret: FieldLike, factory: Address): Address {
  return predictAccountAddressLocally(factory, deriveBootstrapKey(masterSecret).address)
}

export async function signRegistrationConsent(
  masterSecret: FieldLike,
  recordData: Hex,
  chainId: number | bigint,
  accountMetadataRegistry: Hex,
  sipa: Hex,
  owner: Address,
): Promise<{ signature: Hex; bootstrap: Address }> {
  const bootstrap = deriveBootstrapKey(masterSecret)
  const digest = consentDigest(recordData, chainId, accountMetadataRegistry, sipa)
  return {
    signature: await bootstrap.sign({
      hash: accountPersonalSignHash(owner, Number(chainId), digest),
    }),
    bootstrap: bootstrap.address,
  }
}

/**
 * The secp256k1 stealth key recorded as `UserRecord.publicKey`. The scalar is
 * returned so the hook can persist it (SP-B spends the user's SIPAs from it).
 */
export function deriveStealthKey(masterSecret: FieldLike): { scalar: bigint; publicKey: K1Point } {
  const scalar = deriveScalar(masterSecret, "oxide:user-stealth", secp256k1.CURVE.n)
  const uncompressed = secp256k1.getPublicKey(hexToBytes(bytes32(scalar)), false)
  return {
    scalar,
    publicKey: {
      x: BigInt(bytesToHex(uncompressed.subarray(1, 33))),
      y: BigInt(bytesToHex(uncompressed.subarray(33, 65))),
    },
  }
}

export function deriveSwapEscrowRecoveryKey(
  masterSecret: FieldLike,
  swapNonce: Hex,
): { scalar: bigint; address: Address } {
  if (!/^0x[0-9a-fA-F]{64}$/.test(swapNonce)) {
    throw new Error("deriveSwapEscrowRecoveryKey: swapNonce must be 0x-prefixed 32-byte hex")
  }
  const scalar = deriveScalar(
    masterSecret,
    `oxide:swap-escrow-recovery:${swapNonce.toLowerCase()}`,
    secp256k1.CURVE.n,
  )
  return { scalar, address: privateKeyToAccount(bytes32(scalar)).address }
}
