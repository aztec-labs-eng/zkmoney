import { isLogoutBlockedByRegistration, type Session } from "@obsidion/front-core/headless"
import { logout } from "../identity/logout"

export interface CutoverLogout {
  blocked: () => boolean
  run: () => Promise<void>
}

export interface CutoverAccount {
  tag: string
  logout?: CutoverLogout
}

type CutoverSession = Pick<Session, "identity" | "registrations"> & {
  page: Pick<Session["page"], "now"> & Parameters<typeof logout>[0]
}

export function cutoverAccount(session: CutoverSession): CutoverAccount | undefined {
  const tag = session.identity.get().value?.handle
  return tag
    ? {
        tag,
        logout: {
          blocked: () => isLogoutBlockedByRegistration(session),
          run: () => logout(session.page),
        },
      }
    : undefined
}
