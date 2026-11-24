import { WalletError } from "@obsidion/core/errors"
import { useEffect } from "react"
import type { Session } from "../engine/session/session"
import type { ReadonlyStore } from "../engine/store/store"
import { useStore } from "./useStore"

/** The open session of the front's holder, `sessions`; a view renders only once boot opens one. */
export function useSessionOf(sessions: ReadonlyStore<Session | null>): Session {
  const open = useStore(sessions)
  if (!open) throw new WalletError("unknown", "no session is open")
  return open
}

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
