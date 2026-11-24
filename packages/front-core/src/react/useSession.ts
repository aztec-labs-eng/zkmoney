import { WalletError } from "@obsidion/core/errors"
import { createContext, useContext, useEffect } from "react"
import type { Session } from "../engine/session/session"
import { memoryStore, type ReadonlyStore } from "../engine/store/store"
import { useStore } from "./useStore"

const NO_SESSION = memoryStore<Session | null>(null).readonly

/** The front's session holder, mounted once at its root: `useSession` reads the open session in it. */
export const SessionSource = createContext<ReadonlyStore<Session | null>>(NO_SESSION)

/** The open session of the front's holder, `sessions`; a view renders only once boot opens one. */
export function useSessionOf(sessions: ReadonlyStore<Session | null>): Session {
  const open = useStore(sessions)
  if (!open) throw new WalletError("unknown", "no session is open")
  return open
}

/** The open session of the holder `SessionSource` mounts; a view renders only once boot opens one. */
export const useSession = (): Session => useSessionOf(useContext(SessionSource))

/** Builds the session's token and TEE signer once `ready`; they stay up for the session. */
export function useStartAssets(
  { assetsWanted }: Pick<Session, "assetsWanted">,
  ready: boolean,
): void {
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    if (ready) assetsWanted.set(true)
  }, [ready, assetsWanted])
}
