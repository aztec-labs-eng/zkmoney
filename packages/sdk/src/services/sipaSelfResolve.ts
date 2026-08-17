/**
 * SIPA self-resolution — the recipient plays resolver against the resolver's registry public
 * key using its own stealth private key (the ECDH is symmetric, so both sides derive the same
 * message secret). Pure derivation — no gateway, no RPC — except `resolveAddress`, which adds
 * the one Registry CREATE2-predict read on top. The
 * companion `sipa_user_resolution` circuit proves exactly this derivation for ClaimFPC's
 * `broadcast_sipa_with_proof`, so a self-resolved address can be broadcast on L2 with no user
 * signature and no resolver involvement.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import type { EthAddress } from "@aztec/foundation/eth-address"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { secp256k1 } from "@noble/curves/secp256k1"
import { predictSIPA, type SipaDeployArgs } from "@oxide/l1-contracts"
import type { Address, Hex, PublicClient } from "viem"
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

  /**
   * {@link resolve} + the Registry's CREATE2 prediction in one step — the standard self-generated
   * deposit address, shaped exactly as `broadcast_sipa_with_proof` publishes it (resweepable,
   * derived recovery key). The one method here that reads L1. Deterministic in `(day, nonce)`,
   * so callers re-derive rather than persisting the secret.
   */
  async resolveAddress(args: {
    user: AztecAddress
    day: number
    nonce?: number
    publicClient: PublicClient
    accountRegistry: Address
    depositPool: Address
    depositFeeStore: Address
    rollupVersion: bigint
  }): Promise<SelfResolvedSipa> {
    const resolution = await this.resolve(args.user, args.day, args.nonce)
    const sipaArgs: SipaDeployArgs = {
      recipientCommitment: resolution.recipientHash.toString() as Hex,
      recoveryAddress: resolution.recoveryAddress.toString() as Address,
      rollupVersion: args.rollupVersion,
      depositPool: args.depositPool,
      depositFeeStore: args.depositFeeStore,
      resweepable: SELF_BROADCAST_RESWEEPABLE,
    }
    const sipaAddress = await predictSIPA(
      args.publicClient,
      args.accountRegistry,
      sipaArgs.recipientCommitment,
      sipaArgs.recoveryAddress,
      sipaArgs.rollupVersion,
      sipaArgs.depositPool,
      sipaArgs.depositFeeStore,
      sipaArgs.resweepable,
    )
    return { sipaAddress, sipaArgs, resolution }
  }
}

/** A self-resolved SIPA with its on-chain CREATE2 prediction. */
export interface SelfResolvedSipa {
  sipaAddress: Address
  /** The address's CREATE2 preimage, in the Registry's deploy-args shape. */
  sipaArgs: SipaDeployArgs
  resolution: SipaSelfResolution
}
