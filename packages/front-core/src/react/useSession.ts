import { WalletError } from "@obsidion/core/errors"
import type { Session } from "../engine/session/session"
import type { ReadonlyStore } from "../engine/store/store"
import { useStore } from "./useStore"

export function useSessionOf(sessions: ReadonlyStore<Session | null>): Session {
  const open = useStore(sessions)
  if (!open) throw new WalletError("unknown", "no session is open")
  return open
}
