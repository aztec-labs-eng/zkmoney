/**
 * When this device last had each group open, so its feed can mark where the new messages start.
 * Local only: one JSON map of group id to time under the account's namespace.
 */
import { useEffect } from "react"
import type { GroupMessage } from "@obsidion/front-core"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import type { DraftStorage } from "../paylink/linkRecords"

export const GROUP_CHAT_SEEN_KEY = "groupChatSeen.v1"

function readAll(storage: DraftStorage): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(GROUP_CHAT_SEEN_KEY) ?? "{}")
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, number>)
      : {}
  } catch {
    return {}
  }
}

export function chatSeenAt(storage: DraftStorage, groupId: string): number {
  const at = readAll(storage)[groupId]
  return typeof at === "number" && Number.isFinite(at) ? at : 0
}

/** Never earlier than the newest message, so a sender's clock running ahead cannot leave it unread. */
export function markChatSeen(
  storage: DraftStorage,
  groupId: string,
  messages: readonly Pick<GroupMessage, "sentAt">[],
  now: number = Date.now(),
): void {
  const at = Math.max(now, ...messages.map((m) => m.sentAt))
  storage.setItem(GROUP_CHAT_SEEN_KEY, JSON.stringify({ ...readAll(storage), [groupId]: at }))
}

/** Marks the group seen while it is open, and again on leaving for anything that landed meanwhile. */
export function useMarkChatSeen(groupId: string, messages: readonly GroupMessage[]): void {
  useEffect(() => {
    markChatSeen(accountLocalStorage, groupId, messages)
    return () => markChatSeen(accountLocalStorage, groupId, messages)
  }, [groupId, messages])
}
