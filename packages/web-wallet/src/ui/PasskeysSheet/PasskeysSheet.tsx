import { useState } from "react"
import { useNavigate } from "react-router-dom"
import type { EntryAction } from "../../features/backupPasskey/backupPasskeyEntry"
import { LogoutPrompt } from "../../features/identity/LogoutPrompt/LogoutPrompt"
import { openMigrationDialog } from "../../features/migration/migrationDialog"
import { isLogoutBlockedByRegistration } from "../../features/registration/webRegistration"
import { useSession } from "../../session/session"
import { PasskeysModal } from "../PasskeysModal"

/**
 * The Passkeys sheet with the links a blocked add offers, each opening what clears the block.
 * Signing out opens the logout prompt over the sheet, so backing out of it finds the sheet as it was.
 */
export function PasskeysSheet({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const session = useSession()
  const [logout, setLogout] = useState<"confirm" | "blocked">()
  const act = (action: EntryAction) => {
    switch (action) {
      case "signOut":
        return setLogout(isLogoutBlockedByRegistration(session) ? "blocked" : "confirm")
      case "migration":
        onClose()
        return openMigrationDialog()
      case "activity":
      case "deposit":
      case "savings":
        onClose()
        return void navigate(`/${action}`)
    }
  }
  return (
    <>
      <PasskeysModal onClose={onClose} onAction={act} />
      {logout && <LogoutPrompt kind={logout} onClose={() => setLogout(undefined)} />}
    </>
  )
}
