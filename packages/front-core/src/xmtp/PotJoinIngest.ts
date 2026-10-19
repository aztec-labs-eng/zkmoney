/**
 * Verified ingestion of `pot-join` attestations. Stored only when this device holds the pot, the
 * sender's tag binds to the DM peer and to the roster member at the claimed slot, the attested
 * member is that roster member, and the signature checks against the slot's committed pot key over
 * the join message. Chain binding is injected, as for pot signatures.
 */
import type { AztecPotJoinContent } from "@obsidion/sdk"
import type { PotJoinRow, PotJoinStore } from "../core/storages/PotJoinStore.js"
import type { PotRosterResolver, PotSenderBindingResolver } from "./PotSignatureIngest.js"
import type { RequestReceiveStatus } from "./requestReceiverTypes.js"
import type { RequestReceiverLogger } from "./RequestReceiver.js"
import { hasAddress } from "./tagForwardResolver.js"

export interface PotJoinVerifier {
  /** Checks the Schnorr signature over the join message for this chain. Throw when the chain
   * binding is not readable yet. */
  verify(input: {
    potAddress: string
    memberIndex: number
    member: string
    l1Account: string
    pubkey: string
    signature: string
  }): Promise<boolean>
}

const noopLogger: RequestReceiverLogger = { warn: () => undefined }

export class PotJoinIngest {
  constructor(
    private readonly store: Pick<PotJoinStore, "addIfAbsent">,
    private readonly roster: PotRosterResolver,
    private readonly verifier: PotJoinVerifier,
    private readonly binding: PotSenderBindingResolver,
    private readonly logger: RequestReceiverLogger = noopLogger,
  ) {}

  async ingest(
    content: AztecPotJoinContent,
    senderXmtpAddresses: readonly string[] | undefined,
  ): Promise<RequestReceiveStatus> {
    const roster = await this.roster.resolvePotRoster(content.potAddress)
    if (!roster) return { status: "ignored", reason: "unknown-pot" }
    const memberAddress = roster.memberAddresses[content.memberIndex]
    const pubkey = roster.signerPubkeys[content.memberIndex]
    if (!memberAddress || !pubkey || memberAddress.toLowerCase() !== content.member.toLowerCase()) {
      return { status: "ignored", reason: "invalid-pot-join" }
    }

    let identity
    try {
      identity = await this.binding.resolveTagIdentity(content.senderTag)
    } catch (cause) {
      this.logger.warn("[PotJoinIngest] binding resolver threw", { cause: String(cause) })
      return { status: "deferred", reason: "binding-resolver-unavailable" }
    }
    if (
      !identity?.xmtpAddress ||
      !identity.l2Address ||
      !hasAddress(senderXmtpAddresses ?? [], identity.xmtpAddress) ||
      identity.l2Address.toLowerCase() !== memberAddress.toLowerCase()
    ) {
      return { status: "ignored", reason: "sender-binding-mismatch" }
    }

    let valid
    try {
      valid = await this.verifier.verify({
        potAddress: content.potAddress,
        memberIndex: content.memberIndex,
        member: content.member,
        l1Account: content.l1Account,
        pubkey,
        signature: content.signature,
      })
    } catch (cause) {
      this.logger.warn("[PotJoinIngest] verifier unavailable", { cause: String(cause) })
      return { status: "deferred", reason: "pot-verifier-unavailable" }
    }
    if (!valid) return { status: "ignored", reason: "invalid-pot-join" }

    const row: PotJoinRow = {
      memberIndex: content.memberIndex,
      member: content.member.toLowerCase(),
      l1Account: content.l1Account.toLowerCase(),
      signature: content.signature,
      senderTag: content.senderTag,
      receivedAt: Date.now(),
    }
    const { inserted } = await this.store.addIfAbsent(content.potAddress, row)
    return inserted ? { status: "accepted", kind: "pot-join" } : { status: "duplicate" }
  }
}
