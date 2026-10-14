import { useEffect, useState } from "react"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { accountServiceFor } from "../onboarding/oxideOnboarding"

export const inviteLink = (code: string) => `invite.zk.money/${code}`

export interface Invite {
  code?: string
  credited: boolean
}

async function loadInvite(): Promise<Invite> {
  const secretKey = await getAuthService().getSecretKey()
  if (!secretKey) return { credited: false }
  const client = accountServiceFor(getConfig(), { secretKey })
  const [code, status] = await Promise.all([client.inviteCode(), client.inviteStatus()])
  return { code, credited: status.credited > 0 }
}

/** `enabled`: off where no account exists yet, so nothing is read. */
export function useInvite(enabled = true): Invite {
  const [invite, setInvite] = useState<Invite>({ credited: false })
  useEffect(() => {
    if (!enabled) return
    let alive = true
    loadInvite().then(
      (next) => alive && setInvite(next),
      (e) => console.warn("invite lookup failed", e),
    )
    return () => {
      alive = false
    }
  }, [enabled])
  return invite
}
