import { valueOf } from "@obsidion/front-core"
import { useSession } from "../../../session/session"
import { LogoutBlockedModal } from "../../../ui/LogoutBlockedModal"
import { LogoutModal } from "../../../ui/LogoutModal"
import { logout } from "../logout"

/**
 * Asks before signing out: the confirm, or the warning `blocked` gives while the tag is still
 * registering. The opener decides which, as it opens.
 */
export function LogoutPrompt({ blocked, onClose }: { blocked: boolean; onClose: () => void }) {
  const session = useSession()
  const confirm = () =>
    void logout(session.page, () => valueOf(session.wallet)?.pxe.stop() ?? Promise.resolve())
  return blocked ? (
    <LogoutBlockedModal onClose={onClose} onConfirm={confirm} />
  ) : (
    <LogoutModal onClose={onClose} onConfirm={confirm} />
  )
}
