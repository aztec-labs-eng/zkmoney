import { memoryStore, type Store } from "../store/store"

/**
 * Where the account's XMTP inbox stands in its catch-up. "catching-up" is the session's first
 * catch-up, which the chat shows. "refreshing" is a later one, after the client is built again,
 * such as when the page shows again, which runs unseen. "stopped": its saved cursors didn't load,
 * so it receives nothing until the page reloads.
 */
export type InboxState = "idle" | "catching-up" | "refreshing" | "ready" | "stopped"

/**
 * The inbox's catch-up, in memory: "idle" until an inbox runs, and again once it stops. The inbox
 * Task writes it, and the chat reads it to show the catch-up.
 */
export const createXmtpCatchUp = (): Store<InboxState> => memoryStore<InboxState>("idle")
