/**
 * SIPA self-resolution — the recipient plays resolver against the resolver's registry public
 * key using its own stealth private key (the ECDH is symmetric, so both sides derive the same
 * message secret). Pure derivation — no gateway, no RPC — except `resolveAddress`, which adds
 * the one Registry CREATE2-predict read on top. A self-resolved address is broadcast on L2 via
 * ClaimFPC's `broadcast_sipa`, with no user signature and no resolver involvement — eligibility
 * is the sponsoring entrypoint's subscription.
 */

import { Fr } from "@aztec/foundation/curves/bn254"
import type { EthAddress } from "@aztec/foundation/eth-address"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { secp256k1 } from "@noble/curves/secp256k1"
import { predictSIPA, type SipaDeployArgs } from "@oxide/l1-contracts"
import type { Address, Hex, PublicClient } from "viem"
import { buildDepositIntent, readDepositSIPAImplementation, type SipaIntent } from "./sipaIntents.js"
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

  /**
   * {@link resolve} + the Registry's CREATE2 prediction in one step — the standard self-generated
   * deposit address, shaped exactly as `SIPABroadcaster.broadcast_sipa` publishes it (resweepable,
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
    /**
     * `keccak256(registrationData)` when this is a registration SIPA (registration-fee.md §SIPA),
     * left undefined (zero) for a plain deposit. The value is opaque here — front-core owns the
     * record encoding; this only threads it into the seventh `SIPA.Args` word.
     */
    registration?: Hex
    /**
     * Overrides {@link SELF_BROADCAST_RESWEEPABLE}. A registration SIPA is one-shot, so it derives
     * non-resweepable (`false`); a plain self-broadcast stays resweepable.
     */
    resweepable?: boolean
  }): Promise<SelfResolvedSipa> {
    const resolution = await this.resolve(args.user, args.day, args.nonce)
    // A self-broadcast deposit is the deposit intent; its clone delegates to the deposit impl.
    const implementation = await readDepositSIPAImplementation(args.publicClient, args.accountRegistry)
    const intent = buildDepositIntent({
      implementation,
      recipientCommitment: resolution.recipientHash.toString() as Hex,
    })
    const sipaArgs: SipaDeployArgs = {
      implementation,
      intentHash: intent.intentHash,
      recoveryAddress: resolution.recoveryAddress.toString() as Address,
      rollupVersion: args.rollupVersion,
      depositPool: args.depositPool,
      depositFeeStore: args.depositFeeStore,
      resweepable: args.resweepable ?? SELF_BROADCAST_RESWEEPABLE,
      registration: args.registration,
    }
    const sipaAddress = await predictSIPA(
      args.publicClient,
      args.accountRegistry,
      sipaArgs.implementation,
      sipaArgs.intentHash,
      sipaArgs.recoveryAddress,
      sipaArgs.rollupVersion,
      sipaArgs.depositPool,
      sipaArgs.depositFeeStore,
      sipaArgs.resweepable,
      sipaArgs.registration,
    )
    return { sipaAddress, sipaArgs, intent, resolution }
  }
}

/** A self-resolved SIPA with its on-chain CREATE2 prediction. */
export interface SelfResolvedSipa {
  sipaAddress: Address
  /** The address's CREATE2 preimage, in the Registry's deploy-args shape. */
  sipaArgs: SipaDeployArgs
  /** The built deposit intent — `intentData`/`proofs` the broadcast publishes and the sweep reveals. */
  intent: SipaIntent
  resolution: SipaSelfResolution
}
