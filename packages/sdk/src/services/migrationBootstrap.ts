import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { siloNullifier } from "@aztec/stdlib/hash"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import type { FunctionCall } from "@aztec/stdlib/abi"
import type { ExecutionPayload } from "@aztec/stdlib/tx"
import type { SIPABroadcasterContract } from "@obsidion/contracts"
import { decodeUserRecordMetadata, type L1Operation } from "@oxide/l1-contracts"
import { broadcastL1Operation } from "@oxide/oxide-client/broadcaster_calls.js"
import { encodeL1OperationCalldata } from "@oxide/oxide-lib/l1_operation_calldata.js"
import type { Address, PublicClient } from "viem"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
} from "../feePaymentMethod/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../feePaymentMethod/claimFpcBatchGas.js"
import { assertMetadataUpdateFresh, type PreparedMetadataUpdate } from "./metadataMigration.js"
import { buildSipaBroadcast } from "./sipaIntents.js"
import { computeStealthRecipientHash } from "./sipaStealth.js"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { hasClaimFpcSubscription } from "./claimSponsor.js"

type SubscribeOptions = Parameters<typeof buildClaimSubscribePayload>[0]

export type MigrationSponsorship =
  | { kind: "bootstrap"; gate: SubscribeOptions["gate"] }
  | { kind: "registered" }

/** Matches this wallet's ClaimFPC gate.nr and subscribe. Identity is L1 owner, independent of L2 address. */
export async function claimFpcIdentitySubscribed(
  node: Pick<AztecNode, "findLeavesIndexes">,
  fpc: SubscribeOptions["fpcAddress"],
  owner: Address,
  railId: number,
): Promise<boolean> {
  const inner = await poseidon2HashWithSeparator([new Fr(BigInt(owner)), new Fr(railId)], 1236)
  const [leaf] = await node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
    await siloNullifier(fpc, inner),
  ])
  return leaf !== undefined
}

export interface MigrationBootstrapOptions {
  client: PublicClient
  wallet: ObsidionWallet
  metadata: PreparedMetadataUpdate
  broadcaster: SIPABroadcasterContract
  messageSecret: Fr
  refund?: L1Operation
  setupCalls?: FunctionCall[]
  sponsorship: MigrationSponsorship
  fpc: Omit<SubscribeOptions, "innerCalls" | "gate">
}

export interface PreparedMigrationBootstrap {
  payload: ExecutionPayload
  innerCalls: FunctionCall[]
  sendOptions: {
    from: typeof NO_FROM
    sendMessagesAs: SubscribeOptions["user"]
    additionalScopes: SubscribeOptions["user"][]
    fee: ReturnType<typeof claimFpcSponsoredFee>
  }
  metrics: {
    topLevelCalls: number
    metadataBytes: number
    metadataMethod: string
    refundBytes: number
    refundMethod?: string
  }
}

/** Prepare the entire sponsored transaction. This function never sends or consumes the allowance. */
export async function prepareMigrationBootstrap(
  args: MigrationBootstrapOptions,
): Promise<PreparedMigrationBootstrap> {
  if (args.sponsorship.kind === "bootstrap" && args.sponsorship.gate.kind !== "nameClaim") {
    throw new Error("Bootstrap migration requires the NameClaim registration-broadcast rail")
  }
  const { metadata, fpc } = args
  if (args.sponsorship.kind === "bootstrap") {
    if (
      await claimFpcIdentitySubscribed(
        args.wallet.node,
        fpc.fpcAddress,
        metadata.intent.owner,
        fpc.railId,
      )
    ) {
      throw new Error(
        "The registration-broadcast allowance is already spent for this identity and FPC",
      )
    }
  } else if (
    !(await hasClaimFpcSubscription(
      args.wallet,
      fpc.fpcAddress,
      fpc.fpcArtifact,
      fpc.user,
      fpc.railId,
    ))
  ) {
    throw new Error("The destination account has no registered sponsorship subscription")
  }
  const recipient = await computeStealthRecipientHash(args.messageSecret, fpc.user)
  const record = decodeUserRecordMetadata(metadata.intent.metadata)
  if (
    recipient.toString().toLowerCase() !== metadata.intent.recipientCommitment.toLowerCase() ||
    record.l2Address.toLowerCase() !== fpc.user.toString().toLowerCase()
  ) {
    throw new Error("Metadata, deposit secret, and sponsored account must name the same recipient")
  }
  if (
    metadata.intent.namePortalRecipient.toLowerCase() !== fpc.fpcAddress.toString().toLowerCase()
  ) {
    throw new Error("Metadata attestation names a different destination FPC")
  }
  const innerCalls = [...(args.setupCalls ?? [])]
  let refundBytes = 0
  let refundMethod: string | undefined
  if (args.refund) {
    const calldata = Buffer.from(args.refund.calldata.slice(2), "hex")
    const packed = encodeL1OperationCalldata(calldata)
    refundBytes = packed.bytesLen
    refundMethod = packed.tier.method
    const interaction = broadcastL1Operation(
      args.broadcaster,
      EthAddress.fromString(args.refund.target),
      EthAddress.fromString(args.refund.payoutToken),
      calldata,
    )
    innerCalls.push(...(await interaction.request()).calls)
  }
  const sipaCall = buildSipaBroadcast(args.broadcaster, {
    recipient: fpc.user,
    sharedSecretSalt: args.messageSecret,
    implementation: EthAddress.fromString(metadata.deployArgs.implementation),
    recoveryAddress: EthAddress.fromString(metadata.deployArgs.recoveryAddress),
    depositPool: EthAddress.fromString(metadata.destination.pool),
    resweepable: false,
    intent: {
      intentHash: metadata.deployArgs.intentHash,
      intentData: metadata.intentData,
      proofs: metadata.proofs,
    },
  })
  innerCalls.push(...(await sipaCall.request()).calls)
  if (innerCalls.length > 4) throw new Error("Migration exceeds ClaimFPC's four-call batch limit")
  const payload =
    args.sponsorship.kind === "bootstrap"
      ? await buildClaimSubscribePayload({ ...fpc, innerCalls, gate: args.sponsorship.gate })
      : await buildClaimSponsorPayload({ ...fpc, innerCalls })
  await assertMetadataUpdateFresh(args.client, metadata)
  return {
    payload,
    innerCalls,
    sendOptions: {
      from: NO_FROM,
      sendMessagesAs: fpc.user,
      additionalScopes: [fpc.user],
      fee: claimFpcSponsoredFee(fpc.policy, innerCalls),
    },
    metrics: {
      topLevelCalls: innerCalls.length,
      metadataBytes: metadata.payloadBytes,
      metadataMethod: metadata.payloadMethod,
      refundBytes,
      refundMethod,
    },
  }
}
