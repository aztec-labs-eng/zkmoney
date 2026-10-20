/**
 * Verified ingestion of the pot savings messages. A `pot-payout-ticket` or `pot-address` is stored only
 * when this device holds the pot, the sender's tag binds to the DM peer and to the roster member at the
 * claimed slot, and (for a ticket) the slot's pot key signed it for this chain. A `pot-paid` reaches
 * someone outside the pot, so only its sender binding is checked; the claim itself proves the rest.
 */
import type {
  AztecPotAddressContent,
  AztecPotPaidContent,
  AztecPotPayoutTicketContent,
  PayoutTicketWire,
} from "@obsidion/sdk"
import type { PotTicketStore } from "../core/storages/PotTicketStore.js"
import type { PotRosterResolver, PotSenderBindingResolver } from "./PotSignatureIngest.js"
import type { RequestReceiveStatus } from "./requestReceiverTypes.js"
import type { RequestReceiverLogger } from "./RequestReceiver.js"
import { hasAddress } from "./tagForwardResolver.js"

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
  /** A member's gossiped L1 address, so any member's wallet can run it. True when new. */
  address?(content: AztecPotAddressContent): Promise<boolean>
  /** A payout to this account from a pot it is not in. True when new. */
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
    content: AztecPotPayoutTicketContent | AztecPotAddressContent | AztecPotPaidContent,
    senderXmtpAddresses: readonly string[] | undefined,
  ): Promise<RequestReceiveStatus> {
    if (content.kind === "pot-paid") {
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
    const gate = await this.bound(content.senderTag, senderXmtpAddresses, memberAddress)
    if (gate) return gate

    if (content.kind === "pot-address") {
      if (!this.sinks.address) return { status: "ignored", reason: "pot-savings-unavailable" }
      return (await this.sinks.address(content))
        ? { status: "accepted", kind: content.kind }
        : { status: "duplicate" }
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
        senderTag: content.senderTag,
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
    if (
      !identity?.xmtpAddress ||
      !hasAddress(peers ?? [], identity.xmtpAddress) ||
      (member !== undefined &&
        (!identity.l2Address || identity.l2Address.toLowerCase() !== member.toLowerCase()))
    ) {
      return { status: "ignored", reason: "sender-binding-mismatch" }
    }
    return null
  }
}
