import type { LegacySipaDeployArgs } from "@obsidion/l1-contracts/legacy_sipa.js"

import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { secp256k1 } from "@noble/curves/secp256k1"
import type { SipaDeployArgs } from "@obsidion/l1-contracts/sipa_factory.js"
import type { IntentSipaDeployArgs } from "@obsidion/l1-contracts/intent_sipa.js"
import type { SipaGeneration } from "@obsidion/core/types"
import { OxideSipaIntent, predictSipaAddress, sipaFactoryOf } from "./sipaIntents.js"
import type { Address, Hex, PublicClient } from "viem"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import {
  buildDepositIntent,
  readDepositSIPAImplementation,
  type SipaIntent,
} from "./sipaIntents.js"
import {
  MAX_NONCE,
  computeStealthRecipientHash,
  deriveSelfSipaSecret,
  deriveRecoveryAddress,
  type SipaK1Point,
} from "./sipaStealth.js"

export const SELF_BROADCAST_RESWEEPABLE = true

export interface SipaSelfResolution {
  day: number
  nonce: number
  messageSecret: Fr
  recipientHash: Fr
  recoveryCommitment: Fr
  recoveryAccount: EthAddress
}

export function selfSipaNonce(slot: number): number {
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_NONCE) {
    throw new Error(`self SIPA slot out of range: ${slot}`)
  }
  return MAX_NONCE - 1 - slot
}

export interface SipaSelfResolverKeys {
  stealthScalar: bigint
  selfSipaKey: Fr
}

export class SipaSelfResolver {
  readonly userPublicKey: SipaK1Point
  private readonly selfSipaKey: Fr

  constructor(keys: SipaSelfResolverKeys) {
    this.selfSipaKey = keys.selfSipaKey
    const point = secp256k1.ProjectivePoint.BASE.multiply(keys.stealthScalar).toAffine()
    this.userPublicKey = { x: point.x, y: point.y }
  }

  async resolve(
    user: AztecAddress,
    day: number,
    nonce: number,
    recoveryAccount: EthAddress,
    messageSecret: Fr = deriveSelfSipaSecret(this.selfSipaKey, day, nonce),
  ): Promise<SipaSelfResolution> {
    return {
      day,
      nonce,
      messageSecret,
      recipientHash: await computeStealthRecipientHash(messageSecret, user),
      recoveryCommitment: deriveRecoveryCommitment(messageSecret, recoveryAccount),
      recoveryAccount,
    }
  }

  async resolveAddress(args: {
    user: AztecAddress
    recoveryAccount: Address
    protocol?: "legacy-eoa" | "account"
    day: number
    nonce: number
    publicClient: PublicClient
    generation: SipaGeneration
    rollupVersion: bigint
  }): Promise<SelfResolvedSipa> {
    const resolution = await this.resolve(
      args.user,
      args.day,
      args.nonce,
      EthAddress.fromString(args.recoveryAccount),
    )
    const { generation, publicClient } = args
    const implementation = await readDepositSIPAImplementation(publicClient, generation)
    const intent = buildDepositIntent({
      implementation,
      recipientCommitment: resolution.recipientHash.toString() as Hex,
    })
    const common = {
      implementation,
      intentHash: intent.intentHash,
      resweepable: SELF_BROADCAST_RESWEEPABLE,
    }
    const recoveryCommitment = resolution.recoveryCommitment.toString() as Hex
    if (args.protocol !== "legacy-eoa" && generation.sipaFactory && !generation.forwardingTable) {
      throw new Error("intent-factory SIPA set has no forwarding table")
    }
    const sipaArgs: SelfResolvedSipa["sipaArgs"] =
      args.protocol === "legacy-eoa"
        ? {
            ...common,
            rollupVersion: args.rollupVersion,
            recoveryAddress: deriveRecoveryAddress(
              this.userPublicKey,
              resolution.messageSecret,
            ).toString() as Address,
          }
        : generation.sipaFactory
        ? {
            ...common,
            recoveryCommitment,
            rollupVersion: args.rollupVersion,
            forwardingTable: generation.forwardingTable as Address,
          }
        : { ...common, recoveryCommitment }
    const sipaFactory = sipaFactoryOf(generation, OxideSipaIntent.Deposit)
    const sipaAddress = await predictSipaAddress(publicClient, sipaFactory, sipaArgs)
    return { sipaAddress, sipaArgs, intent, resolution }
  }
}

export interface SelfResolvedSipa {
  sipaAddress: Address
  sipaArgs: SipaDeployArgs | IntentSipaDeployArgs | LegacySipaDeployArgs
  intent: SipaIntent
  resolution: SipaSelfResolution
}
