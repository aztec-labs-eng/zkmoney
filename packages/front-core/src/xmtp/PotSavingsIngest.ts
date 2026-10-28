/**
 * Verified ingestion of the pot savings messages. A `pot-payout-ticket` is stored only when this device
 * holds the pot, the sender's tag binds to the DM peer and to the roster member at the claimed slot,
 * and the slot's pot key signed it for this chain. A `pot-paid` reaches whoever a pot paid by tag, in
 * the pot or not, so only its sender binding is checked; the claim itself proves the rest. This
 * wallet's own ticket, sent from another of its devices, is stored as `mine`; its own `pot-paid`
 * went to someone else and is ignored.
 */
import type {
  AztecPotPaidContent,
  AztecPotPayoutTicketContent,
  PayoutTicketWire,
} from "@obsidion/sdk"
import type { PotTicketStore } from "../core/storages/PotTicketStore.js"
import type { PotRosterResolver, PotSenderBindingResolver } from "./PotSignatureIngest.js"
import type { OwnAuthor, RequestReceiveStatus } from "./requestReceiverTypes.js"
import type { RequestReceiverLogger } from "./RequestReceiver.js"
import { hasAddress, ownClaim } from "./tagForwardResolver.js"

export interface PotTicketVerifier {
  /** Checks the ticket against the slot's pot key, the profile's executor and factory, and its expiry
   * unless `anyExpiry`. Throw when the chain binding is not readable yet. */
  verify(input: {
    potAddress: string
    memberIndex: number
    pubkey: string
    ticket: PayoutTicketWire
    anyExpiry?: boolean
  }): Promise<boolean>
}

export interface PotSavingsSinks {
  /** A payment a pot made to this account by its tag. True when new. */
  paid?(content: AztecPotPaidContent): Promise<boolean>
}

const noopLogger: RequestReceiverLogger = { warn: () => undefined }

export class PotSavingsIngest {
  constructor(
    private readonly tickets: Pick<PotTicketStore, "add">,
    private readonly roster: PotRosterResolver,
    private readonly verifier: PotTicketVerifier,
    private readonly binding: PotSenderBindingResolver,
    private readonly sinks: PotSavingsSinks = {},
    private readonly logger: RequestReceiverLogger = noopLogger,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  async ingest(
    content: AztecPotPayoutTicketContent | AztecPotPaidContent,
    senderXmtpAddresses: readonly string[] | undefined,
    own?: OwnAuthor,
  ): Promise<RequestReceiveStatus> {
    const self = ownClaim(own, content.senderTag)
    if (content.kind === "pot-paid") {
      if (self) return { status: "ignored", reason: "own-message" }
      const gate = await this.bound(content.senderTag, senderXmtpAddresses)
      if (gate) return gate
      if (!this.sinks.paid) return { status: "ignored", reason: "pot-savings-unavailable" }
      return (await this.sinks.paid(content))
        ? { status: "accepted", kind: content.kind }
        : { status: "duplicate" }
    }

    const roster = await this.roster.resolvePotRoster(content.potAddress)
    if (!roster) return { status: "ignored", reason: "unknown-pot" }
    const memberAddress = roster.memberAddresses[content.memberIndex]
    const pubkey = roster.signerPubkeys[content.memberIndex]
    if (!memberAddress || !pubkey) return { status: "ignored", reason: "invalid-pot-savings" }
    if (self) {
      if (self.l2Address.toLowerCase() !== memberAddress.toLowerCase()) {
        return { status: "ignored", reason: "sender-binding-mismatch" }
      }
    } else {
      const gate = await this.bound(content.senderTag, senderXmtpAddresses, memberAddress)
      if (gate) return gate
    }

    let valid
    try {
      valid = await this.verifier.verify({
        potAddress: content.potAddress,
        memberIndex: content.memberIndex,
        pubkey,
        ticket: content.ticket,
      })
    } catch (cause) {
      this.logger.warn("[PotSavingsIngest] verifier unavailable", { cause: String(cause) })
      return { status: "deferred", reason: "pot-verifier-unavailable" }
    }
    if (!valid) return { status: "ignored", reason: "invalid-pot-savings" }
    const { inserted } = await this.tickets.add(
      content.potAddress,
      {
        memberIndex: content.memberIndex,
        ticket: content.ticket,
        ...(self ? { mine: true } : { senderTag: content.senderTag }),
        receivedAt: Date.now(),
      },
      this.now(),
    )
    return inserted ? { status: "accepted", kind: content.kind } : { status: "duplicate" }
  }

  /** Null when `tag` binds to the DM peer (and to `member`, when given). */
  private async bound(
    tag: string,
    peers: readonly string[] | undefined,
    member?: string,
  ): Promise<RequestReceiveStatus | null> {
    let identity
    try {
      identity = await this.binding.resolveTagIdentity(tag)
    } catch (cause) {
      this.logger.warn("[PotSavingsIngest] binding resolver threw", { cause: String(cause) })
      return { status: "deferred", reason: "binding-resolver-unavailable" }
    }
    if (!identity?.xmtpAddress) return { status: "ignored", reason: "sender-unresolved" }
    if (
      !hasAddress(peers ?? [], identity.xmtpAddress) ||
      (member !== undefined &&
        (!identity.l2Address || identity.l2Address.toLowerCase() !== member.toLowerCase()))
    ) {
      return { status: "ignored", reason: "sender-binding-mismatch" }
    }
    return null
  }
}
