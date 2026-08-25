/**
 * Bringing members into a group. Two moments, both on the existing invite rail:
 *
 *  - `sendGroupInvites` — one invitation per member the moment the group is named. There is
 *    nothing to deploy and nothing to wait for, so the group already exists on the creator's
 *    device; the invitation carries the roster as it stands so the invitee's device materialises
 *    the same group on receipt.
 *  - `announceGroupRoster` — re-states the roster once a join has delivered somebody's signing key.
 *    Until a member's key has reached a device, that device drops their entries, so this is what
 *    makes the ledger verifiable in every direction.
 *
 * Both are best-effort and per member: one unreachable member never blocks the others. Deps are
 * injected so vitest covers this without a client.
 */
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { PaymentRequest, RequestBroadcaster, RequestStorage } from "@obsidion/front-core"
import { potInviteRequestId, potLinkRequestId } from "../paylink/potDraft"
import { groupManifestUrl, manifestUrlFits } from "./groupManifest"
import { rosterTags, type GroupMember, type GroupRecord } from "./groupStore"

export interface GroupInviteOutcome {
  tag: string
  name: string
  delivered: boolean
}

export interface GroupXmtpDeps {
  broadcaster: Pick<RequestBroadcaster, "announce"> | null
  resolveXmtpAddress(tag: string): Promise<string | null>
  requesterTag: string
  networkId: string
  token: { address: string; symbol?: string; decimals: number }
  store: Pick<RequestStorage, "addIfAbsent">
  origin: string
}

const label = (member: GroupMember): string => member.name ?? `@${member.tag}`

function inviteRow(
  groupId: string,
  member: GroupMember,
  networkId: string,
  decimals: number,
  name?: string,
): PaymentRequest {
  return {
    id: potInviteRequestId(groupId, member.tag),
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
    potKind: "group",
    potName: name,
    networkId,
  }
}

/** The roster as a URL, or undefined when it would not fit the wire's link cap. */
function manifestUrl(group: GroupRecord, deps: GroupXmtpDeps): string | undefined {
  const url = groupManifestUrl(deps.origin, {
    groupId: group.groupId,
    ...(group.name ? { name: group.name } : {}),
    members: group.members,
  })
  return manifestUrlFits(url) ? url : undefined
}

function note(kindWord: string, memberCount: number, name?: string): string {
  const head = name ? `${kindWord}: ${name}` : kindWord
  return `${head} (${memberCount} members)`
}

/** Invite everyone but the creator, persisting one outgoing row each so joins have a row to flip. */
export async function sendGroupInvites(
  group: GroupRecord,
  deps: GroupXmtpDeps,
): Promise<GroupInviteOutcome[]> {
  const url = manifestUrl(group, deps)
  const targets = group.members.filter((m) => m.tag !== deps.requesterTag)
  return Promise.all(
    targets.map(async (member) => {
      await deps.store
        .addIfAbsent(
          inviteRow(group.groupId, member, deps.networkId, deps.token.decimals, group.name),
        )
        .catch(() => {})
      if (!deps.broadcaster) return { tag: member.tag, name: label(member), delivered: false }
      try {
        const result = await deps.broadcaster.announce({
          recipientXmtpAddress: await deps.resolveXmtpAddress(member.tag),
          requestId: potInviteRequestId(group.groupId, member.tag),
          requesterTag: deps.requesterTag,
          amountAtomic: "0",
          token: deps.token,
          networkId: deps.networkId,
          note: note("Group invite", group.members.length, group.name),
          invite: "split-pot",
          potKind: "group",
          potName: group.name,
          ...(url ? { link: url } : {}),
        })
        return { tag: member.tag, name: label(member), delivered: result.status === "sent" }
      } catch {
        return { tag: member.tag, name: label(member), delivered: false }
      }
    }),
  )
}

/**
 * Re-state the roster to everyone but the creator. The row id names the group, so a member's
 * pending invite row is replaced rather than doubled, and a re-announcement overwrites rather than
 * piling up.
 */
export async function announceGroupRoster(
  group: GroupRecord,
  deps: GroupXmtpDeps,
): Promise<GroupInviteOutcome[]> {
  const url = manifestUrl(group, deps)
  const targets = group.members.filter((m) => m.tag !== deps.requesterTag)
  if (!url || !deps.broadcaster) {
    return targets.map((member) => ({ tag: member.tag, name: label(member), delivered: false }))
  }
  return Promise.all(
    targets.map(async (member) => {
      try {
        const result = await deps.broadcaster!.announce({
          recipientXmtpAddress: await deps.resolveXmtpAddress(member.tag),
          requestId: potLinkRequestId(group.groupId),
          requesterTag: deps.requesterTag,
          amountAtomic: "0",
          token: deps.token,
          networkId: deps.networkId,
          note: note("Group", group.members.length, group.name),
          link: url,
          potKind: "group",
          potName: group.name,
        })
        return { tag: member.tag, name: label(member), delivered: result.status === "sent" }
      } catch {
        return { tag: member.tag, name: label(member), delivered: false }
      }
    }),
  )
}

/** Members whose signing key has not reached this device — nobody can verify their entries yet. */
export function unverifiableMembers(group: GroupRecord): string[] {
  return rosterTags(group).filter((tag) => !group.members.find((m) => m.tag === tag)?.signerPubkey)
}
