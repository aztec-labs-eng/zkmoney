import { toBufferBE } from "@aztec-labs/foundation/bigint-buffer"
import { DomainSeparator } from "@aztec-labs/constants"
import { keccak256 } from "@aztec-labs/foundation/crypto/keccak"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { sha256ToField } from "@aztec-labs/foundation/crypto/sha256"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { secp256k1 } from "@noble/curves/secp256k1"
import { DOM_SEP__STEALTH_K, MAX_NONCE } from "@obsidion/core/constants"

export { MAX_NONCE }

const DOM_SEP__SELF_SIPA_SALT = Buffer.from("obsidion:self-sipa-salt")

const CURVE_ORDER = secp256k1.CURVE.n

export interface SipaK1Point {
  x: bigint
  y: bigint
}

function toPoint(point: SipaK1Point) {
  const projective = secp256k1.ProjectivePoint.fromAffine({ x: point.x, y: point.y })
  projective.assertValidity()
  return projective
}

function assertU32(value: number, name: string) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(`${name} is not a u32: ${value}`)
  }
}

function assertSipaCoordinates(day: number, nonce: number) {
  assertU32(day, "day")
  assertU32(nonce, "nonce")
  if (nonce >= MAX_NONCE) {
    throw new Error(`nonce out of range: ${nonce} >= ${MAX_NONCE}`)
  }
}

function assertScalar(value: bigint, name: string) {
  if (value <= 0n || value >= CURVE_ORDER) {
    throw new Error(`${name} not in field`)
  }
}

function computeStealthTweak(day: number, nonce: number): bigint {
  assertSipaCoordinates(day, nonce)
  return sha256ToField([
    new Fr(DOM_SEP__STEALTH_K).toBuffer(),
    toBufferBE(BigInt(day), 32),
    toBufferBE(BigInt(nonce), 32),
  ]).toBigInt()
}

export function deriveSharedSecret(
  counterpartyPublicKey: SipaK1Point,
  ownPrivateKey: bigint,
  day: number,
  nonce: number,
): Fr {
  const point = toPoint(counterpartyPublicKey)
  assertScalar(ownPrivateKey, "private key")
  const k = computeStealthTweak(day, nonce)
  const combined = (ownPrivateKey * k) % CURVE_ORDER
  if (combined === 0n) {
    throw new Error("stealth tweak degenerated to a zero scalar")
  }
  const sharedPoint = point.multiply(combined).toRawBytes(false)
  return sha256ToField([Buffer.from(sharedPoint.subarray(1, 65))])
}

export function deriveSelfSipaSecret(selfSipaKey: Fr, day: number, nonce: number): Fr {
  if (selfSipaKey.isZero()) {
    throw new Error("self SIPA key is zero")
  }
  assertSipaCoordinates(day, nonce)
  return sha256ToField([
    DOM_SEP__SELF_SIPA_SALT,
    selfSipaKey.toBuffer(),
    toBufferBE(BigInt(day), 32),
    toBufferBE(BigInt(nonce), 32),
  ])
}

export function computeStealthRecipientHash(
  sharedSecretSalt: Fr,
  recipient: AztecAddress,
): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [sharedSecretSalt, recipient.toField()],
    DomainSeparator.SECRET_HASH,
  )
}

function pointToEthAddress(point: ReturnType<typeof toPoint>): EthAddress {
  const uncompressed = point.toRawBytes(false)
  return new EthAddress(keccak256(Buffer.from(uncompressed.subarray(1, 65))).subarray(12))
}

export function deriveRecoveryAddress(userPublicKey: SipaK1Point, sharedSecret: Fr): EthAddress {
  const base = toPoint(userPublicKey)
  const tweak = sharedSecret.toBigInt()
  const recoveryPoint =
    tweak === 0n ? base : base.add(secp256k1.ProjectivePoint.BASE.multiply(tweak))
  return pointToEthAddress(recoveryPoint)
}

export function deriveRecoveryPrivateKey(userPrivateKey: bigint, sharedSecret: Fr): bigint {
  assertScalar(userPrivateKey, "private key")
  const key = (userPrivateKey + sharedSecret.toBigInt()) % CURVE_ORDER
  if (key === 0n) {
    throw new Error("recovery key degenerated to zero")
  }
  return key
}
