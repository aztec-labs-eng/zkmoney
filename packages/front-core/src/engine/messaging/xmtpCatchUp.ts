import { memoryStore, type Store } from "../store/store"

export type InboxState = "idle" | "catching-up" | "refreshing" | "ready" | "stopped"

export const createXmtpCatchUp = (): Store<InboxState> => memoryStore<InboxState>("idle")
