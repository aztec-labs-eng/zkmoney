import { useEffect, useState } from "react"
import type { Page } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { loadInvite, type Invite, type InviteSession } from "./loadInvite"

/** `enabled`: off where no account exists yet, so nothing is read. */
export function useInvite(
  session: InviteSession & { page: Pick<Page, "visible"> },
  enabled = true,
): Invite {
  const [invite, setInvite] = useState<Invite>({ credited: false })
  // A friend's deposit lands while this tab is away; the credit shows on return.
  const visible = useStore(session.page.visible)
  // eslint-disable-next-line local/effect-hook -- ZKM-1944
  useEffect(() => {
    if (!enabled || !visible) return
    let alive = true
    void loadInvite(session).then(
      (next) => alive && setInvite(next),
      (e) => console.warn("invite lookup failed", e),
    )
    return () => {
      alive = false
    }
  }, [enabled, session, visible])
  return invite
}
