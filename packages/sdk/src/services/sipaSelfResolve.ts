/**
 * SIPA self-resolution — the recipient plays resolver against the resolver's registry public
 * key using its own stealth private key (the ECDH is symmetric, so both sides derive the same
 * message secret). Pure derivation: no gateway, no RPC, no contract call. The companion
 * `sipa_user_resolution` circuit proves exactly this derivation for ClaimFPC's
 * `broadcast_sipa_with_proof`, so a self-resolved address can be broadcast on L2 with no user
 * signature and no resolver involvement.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import type { EthAddress } from "@aztec/foundation/eth-address"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { secp256k1 } from "@noble/curves/secp256k1"
import {
  MAX_NONCE,
  computeStealthRecipientHash,
  deriveRecoveryAddress,
  deriveSharedSecret,
  type SipaK1Point,
} from "./sipaStealth.js"

/**
 * The `resweepable` flag ClaimFPC's `broadcast_sipa_with_proof` hardcodes. Part of the SIPA's
 * CREATE2 commitment, so an address predicted with a different value is not the address the
 * broadcast publishes.
 */
export const SELF_BROADCAST_RESWEEPABLE = true

export interface SipaSelfResolution {
  day: number
  nonce: number
  /** The ECDH shared secret — the broadcast SIPANote's `shared_secret_salt`. */
  messageSecret: Fr
  recipientHash: Fr
  recoveryAddress: EthAddress
}

/** Days since epoch — the circuit's u32 `day`. Feed it the chain's anchor timestamp, not wall clock. */
export function epochDay(timestampSeconds: number | bigint): number {
  return Number(BigInt(timestampSeconds) / 86400n)
}

/** The circuit's K1Point limb serialization: (lo, hi) 16-byte halves per coordinate. */
export function k1PointLimbs(point: SipaK1Point): { xLo: Fr; xHi: Fr; yLo: Fr; yHi: Fr } {
  const mask = (1n << 128n) - 1n
  return {
    xLo: new Fr(point.x & mask),
    xHi: new Fr(point.x >> 128n),
    yLo: new Fr(point.y & mask),
    yHi: new Fr(point.y >> 128n),
  }
}

/** A resolver-independent nonce. Random keeps collisions with resolver-issued nonces negligible
 * (and a collision only means both parties derived the same deposit address). */
// TODO: can follow some schema
export function randomSipaNonce(): number {
  return Number(Fr.random().toBigInt() % BigInt(MAX_NONCE))
}

export class SipaSelfResolver {
  readonly userPublicKey: SipaK1Point

  constructor(private readonly userPrivateKey: bigint, readonly resolverPublicKey: SipaK1Point) {
    const point = secp256k1.ProjectivePoint.BASE.multiply(userPrivateKey).toAffine()
    this.userPublicKey = { x: point.x, y: point.y }
  }

  /** Derive the SIPA parameters for `(day, nonce)` with `user` as the L2 recipient. */
  async resolve(
    user: AztecAddress,
    day: number,
    nonce: number = randomSipaNonce(),
  ): Promise<SipaSelfResolution> {
    const messageSecret = deriveSharedSecret(
      this.resolverPublicKey,
      this.userPrivateKey,
      day,
      nonce,
    )
    return {
      day,
      nonce,
      messageSecret,
      recipientHash: await computeStealthRecipientHash(messageSecret, user),
      recoveryAddress: deriveRecoveryAddress(this.userPublicKey, messageSecret),
    }
  }

  /** The user key in the circuit's public-input limb order: xlo, xhi, ylo, yhi. */
  userPubKeyLimbs(): [Fr, Fr, Fr, Fr] {
    const { xLo, xHi, yLo, yHi } = k1PointLimbs(this.userPublicKey)
    return [xLo, xHi, yLo, yHi]
  }
}
