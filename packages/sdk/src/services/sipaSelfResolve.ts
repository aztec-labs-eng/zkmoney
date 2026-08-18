/**
 * SIPA self-resolution — the recipient plays resolver against the resolver's registry public
 * key using its own stealth private key (the ECDH is symmetric, so both sides derive the same
 * message secret). Pure derivation: no gateway, no RPC, no contract call. A self-resolved
 * address is broadcast on L2 via ClaimFPC's `broadcast_sipa`, with no user signature and no
 * resolver involvement — eligibility is the sponsoring entrypoint's subscription.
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
 * The `resweepable` flag self-broadcast clients pass to `SIPABroadcaster.broadcast_sipa` and
 * predict the address with. Part of the SIPA's CREATE2 commitment, so an address predicted with a
 * different value is not the address the broadcast publishes.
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
}
