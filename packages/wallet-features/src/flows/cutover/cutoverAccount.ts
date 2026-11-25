import { isLogoutBlockedByRegistration, type Session } from "@obsidion/front-core/headless"
import { logout, stopPageWallet } from "../identity/logout"

/** What the pill's menu signs out with: held behind its own ask while a registration lands. */
export interface CutoverLogout {
  blocked: () => boolean
  run: () => Promise<void>
}

export interface CutoverAccount {
  /** The tag without its "@". */
  tag: string
  /** With one, the pill opens the menu with Logout. */
  logout?: CutoverLogout
}

/** What the pill reads: the tag, the registrations a logout waits for, and the page it signs out of. */
type CutoverSession = Pick<Session, "identity" | "registrations"> & {
  page: Pick<Session["page"], "now"> &
    Parameters<typeof logout>[0] &
    Parameters<typeof stopPageWallet>[0]
}

/** The tag pill's account, with its menu's logout; none for an account without a tag. */
export function cutoverAccount(session: CutoverSession): CutoverAccount | undefined {
  const tag = session.identity.get().value?.handle
  return tag
    ? {
        tag,
        logout: {
          blocked: () => isLogoutBlockedByRegistration(session),
          run: () => logout(session.page, () => stopPageWallet(session.page)),
        },
      }
    : undefined
}
