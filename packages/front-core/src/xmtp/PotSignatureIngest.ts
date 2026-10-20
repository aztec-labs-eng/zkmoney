/**
 * Verified ingestion of `pot-signature` messages. A signature is stored only when (1) this device
 * holds the escrow (roster resolvable from a local link), (2) the sender's tag binds to an address
 * on the DM peer's inbox AND to the roster address at the claimed slot, (3) the proposal is well
 * formed for the roster and hashes to the wire's `proposalHash`, and (4) the Schnorr check against
 * the roster-committed pubkey passes. Chain binding is injected so this stays platform-neutral.
 * This wallet's own signature, sent from another of its devices, binds by its own address instead
 * of the registry and is stored as `mine`.
 */
import {
  computePotProposalHash,
  potProposalFromWire,
  potProposalProblem,
  type AztecPotSignatureContent,
  type PotProposalWire,
} from "@obsidion/sdk"
import type { PotSignatureRow, PotSignatureStore } from "../core/storages/PotSignatureStore.js"
import { potKindOf, type PotKind } from "../core/potKind.js"
import type { OwnAuthor, RequestReceiveStatus } from "./requestReceiverTypes.js"
import type { RequestReceiverLogger } from "./RequestReceiver.js"
import { hasAddress, ownClaim } from "./tagForwardResolver.js"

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
   * Checks the Schnorr signature against `pubkey` over the escrow-bound approval of `proposal`.
   * Only the chain binding (chain id, rollup version) is not derivable here, which is why this is
   * injected. Throw when that binding is not readable yet.
   */
  verify(input: {
    potAddress: string
    proposal: PotProposalWire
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

/** The proposal's own hash, or null when it is malformed for a roster of `memberCount`. */
export function wireProposalHash(proposal: PotProposalWire, memberCount: number): string | null {
  try {
    const parsed = potProposalFromWire(proposal)
    if (potProposalProblem(parsed, memberCount)) return null
    return computePotProposalHash(parsed)
  } catch {
    return null
  }
}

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
    own?: OwnAuthor,
  ): Promise<RequestReceiveStatus> {
    const roster = await this.roster.resolvePotRoster(content.potAddress)
    if (!roster) return { status: "ignored", reason: "unknown-pot" }

    const memberAddress = roster.memberAddresses[content.memberIndex]
    const pubkey = roster.signerPubkeys[content.memberIndex]
    const hash = wireProposalHash(content.proposal, roster.memberAddresses.length)
    if (
      !memberAddress ||
      !pubkey ||
      !hash ||
      hash.toLowerCase() !== content.proposalHash.toLowerCase()
    ) {
      return { status: "ignored", reason: "invalid-pot-signature" }
    }

    const self = ownClaim(own, content.senderTag)
    let senderXmtpAddress: string | undefined
    if (self) {
      if (self.l2Address.toLowerCase() !== memberAddress.toLowerCase()) {
        return { status: "ignored", reason: "sender-binding-mismatch" }
      }
    } else {
      let identity
      try {
        identity = await this.binding.resolveTagIdentity(content.senderTag)
      } catch (cause) {
        this.logger.warn("[PotSignatureIngest] binding resolver threw", { cause: String(cause) })
        return { status: "deferred", reason: "binding-resolver-unavailable" }
      }
      if (!identity?.xmtpAddress) return { status: "ignored", reason: "sender-unresolved" }
      if (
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
      senderXmtpAddress = identity.xmtpAddress
    }

    let verdict
    try {
      verdict = await this.verifier.verify({
        potAddress: content.potAddress,
        proposal: content.proposal,
        pubkey,
        signature: content.signature,
        potKind: potKindOf(content),
      })
    } catch (cause) {
      this.logger.warn("[PotSignatureIngest] verifier unavailable", { cause: String(cause) })
      return { status: "deferred", reason: "pot-verifier-unavailable" }
    }
    if (!verdict.valid || verdict.proposalHash.toLowerCase() !== hash.toLowerCase()) {
      return { status: "ignored", reason: "invalid-pot-signature" }
    }

    const row: PotSignatureRow = {
      proposalHash: hash.toLowerCase(),
      proposal: content.proposal,
      ...(content.bundleId && { bundleId: content.bundleId }),
      memberIndex: content.memberIndex,
      pubkey,
      signature: content.signature,
      ...(self
        ? { mine: true }
        : { senderTag: content.senderTag, senderXmtpAddress: senderXmtpAddress! }),
      receivedAt: Date.now(),
    }
    const { inserted } = await this.store.addIfAbsent(content.potAddress, row)
    return inserted ? { status: "accepted", kind: "pot-signature" } : { status: "duplicate" }
  }
}
