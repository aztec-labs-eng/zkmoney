import { useEffect, useState } from "react"
import { loadInvite, type Invite } from "@obsidion/wallet-features/flows/invite/loadInvite"
import { useSession } from "@obsidion/front-core/react"

/** `enabled`: off where no account exists yet, so nothing is read. */
export function useInvite(enabled = true): Invite {
  const [invite, setInvite] = useState<Invite>({ credited: false })
  const session = useSession()
  // eslint-disable-next-line local/effect-hook -- ZKM-1944
  useEffect(() => {
    if (!enabled) return
    let alive = true
    const load = () =>
      loadInvite(session).then(
        (next) => alive && setInvite(next),
        (e) => console.warn("invite lookup failed", e),
      )
    void load()
    // A friend's deposit lands while this tab is away; the credit shows on return.
    const shown = () => {
      if (document.visibilityState !== "hidden") void load()
    }
    document.addEventListener("visibilitychange", shown)
    return () => {
      alive = false
      document.removeEventListener("visibilitychange", shown)
    }
  }, [enabled, session])
  return invite
}
