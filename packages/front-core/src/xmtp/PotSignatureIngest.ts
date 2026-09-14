/**
 * Verified ingestion of `pot-signature` messages. A signature is
 * stored only when (1) this device holds the escrow (roster resolvable from a local link), (2) the
 * sender's tag binds to an address on the DM peer's inbox AND to the roster address at the claimed slot, (3) the wire
 * proposal hash matches the amounts, and (4) the Schnorr check against the roster-committed pubkey
 * passes. Crypto and chain binding are injected so this stays platform-neutral.
 *
 * Amounts are always in roster order.
 */
import type { AztecPotSignatureContent } from "@obsidion/sdk"
import type { PotSignatureRow, PotSignatureStore } from "../core/storages/PotSignatureStore.js"
import { potKindOf, type PotKind } from "../core/potKind.js"
import type { RequestReceiveStatus } from "./requestReceiverTypes.js"
import type { RequestReceiverLogger } from "./RequestReceiver.js"
import { hasAddress } from "./tagForwardResolver.js"

/** Roster of a pot this device holds a link for: member L2 addresses + signer pubkeys, in slot order. */
export interface PotRoster {
  memberAddresses: string[]
  signerPubkeys: string[]
}

export interface PotRosterResolver {
  /** `null` when this device holds no link for the pot. */
  resolvePotRoster(potAddress: string): Promise<PotRoster | null>
}

export interface PotSignatureVerifier {
  /**
   * Recomputes the proposal hash and checks the Schnorr signature against `pubkey` over the
   * escrow-bound message. Only the chain binding (chain id, rollup version) is not derivable here,
   * which is why this is injected. Throw when that binding is not readable yet.
   */
  verify(input: {
    potAddress: string
    /** Roster-ordered amounts, straight off the wire. */
    amountsAtomic: string[]
    pubkey: string
    signature: string
    potKind: PotKind
  }): Promise<{ valid: boolean; proposalHash: string }>
}

export interface PotSenderBindingResolver {
  /** Registry identity for a tag: published XMTP binding + L2 address. `null` if unresolved;
   * throw on transport failure. */
  resolveTagIdentity(tag: string): Promise<{ xmtpAddress?: string; l2Address?: string } | null>
}

const noopLogger: RequestReceiverLogger = { warn: () => undefined }

export class PotSignatureIngest {
  constructor(
    private readonly store: Pick<PotSignatureStore, "addIfAbsent">,
    private readonly roster: PotRosterResolver,
    private readonly verifier: PotSignatureVerifier,
    private readonly binding: PotSenderBindingResolver,
    private readonly logger: RequestReceiverLogger = noopLogger,
  ) {}

  async ingest(
    content: AztecPotSignatureContent,
    senderXmtpAddresses: readonly string[] | undefined,
  ): Promise<RequestReceiveStatus> {
    const roster = await this.roster.resolvePotRoster(content.potAddress)
    if (!roster) return { status: "ignored", reason: "unknown-pot" }

    const memberAddress = roster.memberAddresses[content.memberIndex]
    const pubkey = roster.signerPubkeys[content.memberIndex]
    if (
      !memberAddress ||
      !pubkey ||
      content.amountsAtomic.length !== roster.memberAddresses.length
    ) {
      return { status: "ignored", reason: "invalid-pot-signature" }
    }

    let identity
    try {
      identity = await this.binding.resolveTagIdentity(content.senderTag)
    } catch (cause) {
      this.logger.warn("[PotSignatureIngest] binding resolver threw", { cause: String(cause) })
      return { status: "deferred", reason: "binding-resolver-unavailable" }
    }
    if (
      !identity?.xmtpAddress ||
      !identity.l2Address ||
      !hasAddress(senderXmtpAddresses ?? [], identity.xmtpAddress) ||
      identity.l2Address.toLowerCase() !== memberAddress.toLowerCase()
    ) {
      this.logger.warn("[PotSignatureIngest] sender binding mismatch — signature dropped", {
        tag: content.senderTag,
        memberIndex: content.memberIndex,
      })
      return { status: "ignored", reason: "sender-binding-mismatch" }
    }

    let verdict
    try {
      verdict = await this.verifier.verify({
        potAddress: content.potAddress,
        amountsAtomic: content.amountsAtomic,
        pubkey,
        signature: content.signature,
        potKind: potKindOf(content),
      })
    } catch (cause) {
      this.logger.warn("[PotSignatureIngest] verifier unavailable", { cause: String(cause) })
      return { status: "deferred", reason: "pot-verifier-unavailable" }
    }
    if (
      !verdict.valid ||
      verdict.proposalHash.toLowerCase() !== content.proposalHash.toLowerCase()
    ) {
      return { status: "ignored", reason: "invalid-pot-signature" }
    }

    const row: PotSignatureRow = {
      proposalHash: verdict.proposalHash,
      amountsAtomic: content.amountsAtomic,
      memberIndex: content.memberIndex,
      pubkey,
      signature: content.signature,
      senderTag: content.senderTag,
      senderXmtpAddress: identity.xmtpAddress,
      receivedAt: Date.now(),
    }
    const { inserted } = await this.store.addIfAbsent(content.potAddress, row)
    return inserted ? { status: "accepted", kind: "pot-signature" } : { status: "duplicate" }
  }
}
