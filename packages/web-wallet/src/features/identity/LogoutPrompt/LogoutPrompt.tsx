import { valueOf } from "@obsidion/front-core"
import { useSession } from "../../../session/session"
import { LogoutBlockedModal } from "../../../ui/LogoutBlockedModal"
import { LogoutModal } from "../../../ui/LogoutModal"
import { logout } from "../logout"

/**
 * Asks before signing out: the confirm, or the warning while the tag is still registering. The opener
 * picks which as it opens.
 */
export function LogoutPrompt({
  kind,
  onClose,
}: {
  kind: "confirm" | "blocked"
  onClose: () => void
}) {
  const session = useSession()
  const confirm = () =>
    void logout(session.page, () => valueOf(session.wallet)?.pxe.stop() ?? Promise.resolve())
  return kind === "blocked" ? (
    <LogoutBlockedModal onClose={onClose} onConfirm={confirm} />
  ) : (
    <LogoutModal onClose={onClose} onConfirm={confirm} />
  )
}
