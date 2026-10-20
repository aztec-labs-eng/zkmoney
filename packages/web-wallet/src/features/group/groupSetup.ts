/**
 * Where a new group stands before it opens: who has joined, and when each outstanding invite went
 * out. Read from the creator's outgoing invite rows, which a join flips to `accepted`. Pure.
 */
import type { PaymentRequest } from "@obsidion/front-core"
import { potInviteRequestId } from "../paylink/potDraft"
import type { GroupRecord } from "./groupStore"

export interface MemberJoinState {
  tag: string
  joined: boolean
  /** When the invite went out, for a member who has not joined. */
  sentAt?: number
}

export function memberJoinStates(
  group: GroupRecord,
  myTag: string,
  requests: PaymentRequest[],
): MemberJoinState[] {
  const byId = new Map(requests.map((row) => [row.id, row]))
  return group.members.map(({ tag }) => {
    if (tag === myTag) return { tag, joined: true }
    const row = byId.get(potInviteRequestId(group.groupId, tag))
    if (row?.status === "accepted") return { tag, joined: true }
    return { tag, joined: false, ...(row ? { sentAt: row.createdAt } : {}) }
  })
}

/** Only the creator holds a setup step; it ends when they open the group or the last member joins. */
export function needsSetup(group: GroupRecord, states: MemberJoinState[]): boolean {
  if (group.role !== "created" || group.openedAt !== undefined) return false
  return states.some((s) => !s.joined)
}

const WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
]

/** `four` for 4; a roster never passes ten, and past that the figure stands. */
export function countWord(n: number): string {
  return WORDS[n] ?? String(n)
}
