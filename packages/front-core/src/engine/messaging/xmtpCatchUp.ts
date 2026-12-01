import { memoryStore, type Store } from "../store/store"

/** Where the account's XMTP inbox stands in its catch-up. */
export type InboxState = "idle" | "catching-up" | "ready"

/**
 * The inbox's catch-up, in memory: "idle" until an inbox runs, and again once it stops. The inbox
 * Task writes it, and the chat reads it to show the catch-up.
 */
export const createXmtpCatchUp = (): Store<InboxState> => memoryStore<InboxState>("idle")
