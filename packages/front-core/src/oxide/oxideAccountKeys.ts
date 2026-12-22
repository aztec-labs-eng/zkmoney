import {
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
import { Fr } from "@aztec-labs/aztec.js/fields"
import { OXIDE_L1_BOOTSTRAP_KEY_LABEL, OXIDE_SELF_SIPA_KEY_LABEL } from "@obsidion/core/constants"
import type { SipaSelfResolverKeys } from "@obsidion/sdk"
import { WalletError } from "../engine/errors"

export interface FieldLike {
  toString(): string
}

export interface K1Point {
  x: bigint
  y: bigint
}

export function bytes32(value: bigint): Hex {
  return `0x${value.toString(16).padStart(64, "0")}`
}

function deriveScalar(masterSecret: FieldLike, label: string, order: bigint): bigint {
  const secretHex = masterSecret.toString()
  if (!/^0x[0-9a-fA-F]+$/.test(secretHex)) {
    throw new WalletError(
      "invariant",
      `deriveScalar: input.toString() must be 0x-hex, got "${secretHex.slice(0, 12)}…"`,
    )
  }
  const scalar = BigInt(keccak256(concat([secretHex as Hex, bytesToHex(toBytes(label))]))) % order
  return scalar === 0n ? 1n : scalar
}

export function deriveBootstrapKey(masterSecret: FieldLike): PrivateKeyAccount {
  return privateKeyToAccount(bytes32(deriveBootstrapScalar(masterSecret)))
}

export function deriveBootstrapScalar(masterSecret: FieldLike): bigint {
  return deriveScalar(masterSecret, OXIDE_L1_BOOTSTRAP_KEY_LABEL, secp256k1.CURVE.n)
}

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

export function deriveSelfSipaKey(masterSecret: FieldLike): Fr {
  return new Fr(deriveScalar(masterSecret, OXIDE_SELF_SIPA_KEY_LABEL, Fr.MODULUS))
}

export function selfSipaResolverKeys(masterSecret: FieldLike): SipaSelfResolverKeys {
  return {
    stealthScalar: deriveStealthKey(masterSecret).scalar,
    selfSipaKey: deriveSelfSipaKey(masterSecret),
  }
}

export function deriveSwapEscrowRecoverySalt(masterSecret: FieldLike, swapNonce: Hex): Fr {
  if (!/^0x[0-9a-fA-F]{64}$/.test(swapNonce)) {
    throw new WalletError(
      "invariant",
      "deriveSwapEscrowRecoverySalt: swapNonce must be 0x-prefixed 32-byte hex",
    )
  }
  return new Fr(
    deriveScalar(
      masterSecret,
      `oxide:swap-escrow-recovery-salt:${swapNonce.toLowerCase()}`,
      Fr.MODULUS,
    ),
  )
}

export function deriveStablecoinPayoutRecoverySalt(secret: FieldLike, nonce: Hex): Fr {
  if (!/^0x[0-9a-fA-F]{64}$/.test(nonce)) {
    throw new WalletError(
      "invariant",
      "a stablecoin payout's nonce must be 0x-prefixed 32-byte hex",
    )
  }
  return new Fr(
    deriveScalar(
      secret,
      `oxide:stablecoin-payout-recovery-salt:${nonce.toLowerCase()}`,
      Fr.MODULUS,
    ),
  )
}

export function deriveSkyEscrowSalts(
  masterSecret: FieldLike,
  nonce: Hex,
): { recipient: Fr; recovery: Fr } {
  return moveSalts(masterSecret, nonce, "sky-escrow")
}

export function deriveVaultMoveSalts(
  masterSecret: FieldLike,
  nonce: Hex,
): { recipient: Fr; recovery: Fr } {
  return moveSalts(masterSecret, nonce, "position-move")
}

function moveSalts(
  masterSecret: FieldLike,
  nonce: Hex,
  label: string,
): { recipient: Fr; recovery: Fr } {
  if (!/^0x[0-9a-fA-F]{64}$/.test(nonce)) {
    throw new WalletError("invariant", "a move's nonce must be 0x-prefixed 32-byte hex")
  }
  const salt = (purpose: string) =>
    new Fr(
      deriveScalar(
        masterSecret,
        `oxide:${label}-${purpose}-salt:${nonce.toLowerCase()}`,
        Fr.MODULUS,
      ),
    )
  return { recipient: salt("recipient"), recovery: salt("recovery") }
}
