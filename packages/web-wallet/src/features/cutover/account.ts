import { logout, stopPageWallet } from "@obsidion/wallet-features/flows/identity/logout"
import { isLogoutBlockedByRegistration } from "@obsidion/front-core"
import type { CutoverAccount } from "./parts"
import { useSession } from "@obsidion/front-core/react"

/** The tag pill's account, with its menu's logout; none for an account without a tag. */
export function useCutoverAccount(): CutoverAccount | undefined {
  const session = useSession()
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
