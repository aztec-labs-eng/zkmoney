/**
 * Bringing members into a group. Two moments, both on the existing invite rail:
 *
 *  - `sendGroupInvites` — one invitation per member the moment the group is named. There is
 *    nothing to deploy and nothing to wait for, so the group already exists on the creator's
 *    device; the invitation carries the roster as it stands so the invitee's device materialises
 *    the same group on receipt.
 *  - `announceGroupRoster` — re-states the roster once a join has delivered somebody's signing key.
 *    Until a member's key has reached a device, that device parks their entries, so this is what
 *    makes the ledger verifiable in every direction.
 *
 * Both are best-effort and per member: one unreachable member never blocks the others. Deps are
 * injected so vitest covers this without a client.
 */
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { PaymentRequest, RequestBroadcaster, RequestStorage } from "@obsidion/front-core"
import type { InviteFailure } from "../paylink/inviteResend"
import { potInviteRequestId, potLinkRequestId } from "../paylink/potDraft"
import { encodeGroupManifest, groupManifestUrl, manifestUrlFits } from "./groupManifest"
import { rosterTags, type GroupMember, type GroupRecord } from "./groupStore"

export interface GroupInviteOutcome {
  tag: string
  name: string
  delivered: boolean
  /** Only on a failure. `unreachable` names the stale-binding case rather than blaming the send. */
  reason?: InviteFailure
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

/** The creator's outgoing row for one member's invite; joins flip it. */
export function groupInviteRow(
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

/**
 * Invite everyone but the creator, persisting one outgoing row each so joins have a row to flip.
 * `only` narrows it to named members, which is what a resend uses: the row is `addIfAbsent` and the
 * request id is derived from the group, so re-running it re-announces rather than doubling.
 */
export async function sendGroupInvites(
  group: GroupRecord,
  deps: GroupXmtpDeps,
  only?: string[],
): Promise<GroupInviteOutcome[]> {
  const url = manifestUrl(group, deps)
  const wanted = only && new Set(only.map((tag) => tag.toLowerCase()))
  const targets = group.members.filter(
    (m) => m.tag !== deps.requesterTag && (!wanted || wanted.has(m.tag.toLowerCase())),
  )
  return Promise.all(
    targets.map(async (member) => {
      await deps.store
        .addIfAbsent(
          groupInviteRow(group.groupId, member, deps.networkId, deps.token.decimals, group.name),
        )
        .catch(() => {})
      if (!deps.broadcaster) {
        return { tag: member.tag, name: label(member), delivered: false, reason: "failed" }
      }
      try {
        const xmtpAddress = await deps.resolveXmtpAddress(member.tag)
        if (!xmtpAddress) {
          return { tag: member.tag, name: label(member), delivered: false, reason: "unreachable" }
        }
        const result = await deps.broadcaster.announce({
          recipientXmtpAddress: xmtpAddress,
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
        return result.status === "sent"
          ? { tag: member.tag, name: label(member), delivered: true }
          : { tag: member.tag, name: label(member), delivered: false, reason: "failed" }
      } catch {
        return { tag: member.tag, name: label(member), delivered: false, reason: "failed" }
      }
    }),
  )
}

/**
 * Re-state the roster to everyone but the creator, or to the members `only` names. The row id names
 * the group, so a re-announcement replaces the member's stored roster rather than piling up.
 */
export async function announceGroupRoster(
  group: GroupRecord,
  deps: GroupXmtpDeps,
  only?: string[],
): Promise<GroupInviteOutcome[]> {
  const url = manifestUrl(group, deps)
  const wanted = only && new Set(only.map((tag) => tag.toLowerCase()))
  const targets = group.members.filter(
    (m) => m.tag !== deps.requesterTag && (!wanted || wanted.has(m.tag.toLowerCase())),
  )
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

/**
 * Re-state each roster to the members it has not reached yet. `reached` holds `<roster>\n<tag>` per
 * member and outlives the call, so a re-read never re-sends and a failed send is retried. A send in
 * flight counts as reached until it fails.
 */
export async function announceOwedRosters(
  groups: GroupRecord[],
  deps: GroupXmtpDeps,
  reached: Set<string>,
): Promise<void> {
  if (!deps.broadcaster) return
  for (const group of groups) {
    const roster = encodeGroupManifest({
      groupId: group.groupId,
      ...(group.name ? { name: group.name } : {}),
      members: group.members,
    })
    const key = (tag: string) => `${roster}\n${tag}`
    const owed = group.members
      .map((m) => m.tag)
      .filter((tag) => tag !== deps.requesterTag && !reached.has(key(tag)))
    if (owed.length === 0) continue
    owed.forEach((tag) => reached.add(key(tag)))
    const outcomes = await announceGroupRoster(group, deps, owed)
    for (const o of outcomes) if (!o.delivered) reached.delete(key(o.tag))
  }
}

/**
 * The XMTP legs' dependencies as this browser can supply them, or `null` while the identity, the
 * token or the network is not yet known. One builder so the sync mount and the group screen send on
 * exactly the same terms.
 */
export function groupXmtpDeps(input: {
  tokenAddress: string | undefined
  requesterTag: string | undefined
  networkId: string | null | undefined
  token: { symbol?: string; decimals: number }
  broadcaster: Pick<RequestBroadcaster, "announce"> | null
  resolveXmtpAddress(tag: string): Promise<string | null>
  store: Pick<RequestStorage, "addIfAbsent">
  origin: string
}): GroupXmtpDeps | null {
  const { tokenAddress, requesterTag, networkId } = input
  if (!tokenAddress || !requesterTag || !networkId) return null
  return {
    broadcaster: input.broadcaster,
    resolveXmtpAddress: input.resolveXmtpAddress,
    requesterTag,
    networkId,
    token: { address: tokenAddress, symbol: input.token.symbol, decimals: input.token.decimals },
    store: input.store,
    origin: input.origin,
  }
}

/** Members whose signing key has not reached this device — nobody can verify their entries yet. */
export function unverifiableMembers(group: GroupRecord): string[] {
  return rosterTags(group).filter((tag) => !group.members.find((m) => m.tag === tag)?.signerPubkey)
}
