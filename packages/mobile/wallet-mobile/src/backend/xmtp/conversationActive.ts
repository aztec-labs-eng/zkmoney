import type { Conversation } from "@xmtp/react-native-sdk"

/**
 * Whether the current installation is an active member of the conversation
 * (R7/R7a). Defensive: if the SDK fork lacks `isActive`, or the call throws,
 * treat it as active so a conversation is never silently dropped — at worst a
 * later `sync()` hits the existing "Group is inactive" path. A definite `false`
 * means inactive (read-only until a participant reactivates it; skip syncing).
 *
 * Single source of truth shared by the receiver driver, the inbox summary, and
 * the archive backup port so the probe logic can't drift between them.
 */
export async function isConversationActive(c: Conversation<any>): Promise<boolean> {
  const fn = (c as unknown as { isActive?: () => boolean | Promise<boolean> }).isActive
  if (typeof fn !== "function") return true
  try {
    return await fn.call(c)
  } catch {
    return true
  }
}
