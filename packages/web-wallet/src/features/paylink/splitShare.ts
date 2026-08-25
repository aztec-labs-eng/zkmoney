/**
 * XMTP legs of the pot and group lifecycle, creator side. Two moments:
 *
 *  - `sendPotInvites` — before anything exists on-chain, each picked contact gets an invitation
 *    (a payment-request message marked `invite: "split-pot"`). The creator persists one outgoing
 *    row per member; the member's accept/decline signal flips that row, which is what gates the
 *    deploy. The row id (`potInviteRequestId`) is the join key.
 *  - `sharePotWithMembers` — after deploy, each member gets the pot itself: a request whose
 *    `link` carries the pot URL, landing in their chat with an open affordance.
 *
 * Both are best-effort and per-member — one unreachable member never blocks the others. Deps are
 * injected so vitest covers this without a client.
 */
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { SplitPayoutMode } from "@obsidion/core/types"
import type {
  PaymentRequest,
  PotKind,
  RequestBroadcaster,
  RequestStorage,
} from "@obsidion/front-core"
import { potInviteRequestId, potLinkRequestId, type PotDraftMember } from "./potDraft"

export interface PotShareOutcome {
  tag: string
  name: string
  delivered: boolean
}

export interface PotXmtpDeps {
  broadcaster: Pick<RequestBroadcaster, "announce"> | null
  resolveXmtpAddress(tag: string): Promise<string | null>
  requesterTag: string
  networkId: string
  token: { address: string; symbol?: string; decimals: number }
}

export interface PotInviteDeps extends PotXmtpDeps {
  store: Pick<RequestStorage, "addIfAbsent">
}

/** Mint the creator's outgoing invite row for one member — the row the accept/decline flips. */
export function newPotInviteRow(
  draftId: string,
  member: PotDraftMember,
  networkId: string,
  decimals: number,
  mode: SplitPayoutMode = "multisig",
  potKind: PotKind = "pot",
  potName?: string,
): PaymentRequest {
  return {
    id: potInviteRequestId(draftId, member.tag),
    contactTag: member.tag,
    amount: 0,
    asset: WALLET_TOKEN_SYMBOL,
    direction: "outgoing",
    status: "pending",
    createdAt: Date.now(),
    kind: "contact",
    amountAtomic: "0",
    tokenDecimals: decimals,
    invite: "split-pot",
    potMode: mode,
    potKind,
    potName,
    networkId,
  }
}

/** What an invite and a share call the thing, per flavor. */
const KIND_NOUN: Record<PotKind, string> = { pot: "Pot", group: "Group" }

/** A name follows a colon, the same shape the chat bubble reads. */
function named(label: string, name: string | undefined): string {
  return name ? `${label}: ${name}` : label
}

function inviteNote(potKind: PotKind, memberCount: number, name?: string): string {
  return `${named(`${KIND_NOUN[potKind]} invite`, name)} (${memberCount} members)`
}

function sharedNote(potKind: PotKind, memberCount: number, name?: string): string {
  return `${named(`Shared ${KIND_NOUN[potKind].toLowerCase()}`, name)} (${memberCount} members)`
}

/** Invite members to a drafted pot or group: persist one outgoing row each, then announce. */
export async function sendPotInvites(
  draftId: string,
  members: PotDraftMember[],
  memberCount: number,
  deps: PotInviteDeps,
  mode: SplitPayoutMode = "multisig",
  potKind: PotKind = "pot",
  potName?: string,
): Promise<PotShareOutcome[]> {
  return Promise.all(
    members.map(async (member) => {
      // A duplicate row (re-invite) is fine — the announce below is the point.
      await deps.store
        .addIfAbsent(
          newPotInviteRow(
            draftId,
            member,
            deps.networkId,
            deps.token.decimals,
            mode,
            potKind,
            potName,
          ),
        )
        .catch(() => {})
      if (!deps.broadcaster) return { tag: member.tag, name: member.name, delivered: false }
      try {
        const xmtpAddress = await deps.resolveXmtpAddress(member.tag)
        const result = await deps.broadcaster.announce({
          recipientXmtpAddress: xmtpAddress,
          requestId: potInviteRequestId(draftId, member.tag),
          requesterTag: deps.requesterTag,
          amountAtomic: "0",
          token: deps.token,
          networkId: deps.networkId,
          note: inviteNote(potKind, memberCount, potName),
          invite: "split-pot",
          potMode: mode,
          potKind,
          potName,
        })
        return { tag: member.tag, name: member.name, delivered: result.status === "sent" }
      } catch {
        return { tag: member.tag, name: member.name, delivered: false }
      }
    }),
  )
}

/**
 * Deliver the created pot or group to every member; amount `"0"`, `link` carries its URL. The row
 * id names the draft it fulfils, so a member's pending row is replaced rather than doubled.
 */
export async function sharePotWithMembers(
  draftId: string,
  targets: PotDraftMember[],
  potUrl: string,
  memberCount: number,
  deps: PotXmtpDeps,
  potKind: PotKind = "pot",
  potName?: string,
): Promise<PotShareOutcome[]> {
  return Promise.all(
    targets.map(async (target) => {
      if (!deps.broadcaster) return { tag: target.tag, name: target.name, delivered: false }
      try {
        const xmtpAddress = await deps.resolveXmtpAddress(target.tag)
        const result = await deps.broadcaster.announce({
          recipientXmtpAddress: xmtpAddress,
          requestId: potLinkRequestId(draftId),
          requesterTag: deps.requesterTag,
          amountAtomic: "0",
          token: deps.token,
          networkId: deps.networkId,
          note: sharedNote(potKind, memberCount, potName),
          link: potUrl,
          potKind,
          potName,
        })
        return { tag: target.tag, name: target.name, delivered: result.status === "sent" }
      } catch {
        return { tag: target.tag, name: target.name, delivered: false }
      }
    }),
  )
}
