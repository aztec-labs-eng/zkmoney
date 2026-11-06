import { useNavigate } from "react-router-dom"
import { openMigrationDialog } from "../../features/migration/migrationDialog"
import { PasskeysModal } from "../PasskeysModal"

/** The Passkeys sheet with the links a blocked add offers, each opening what clears the block. */
export function PasskeysSheet({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  return (
    <PasskeysModal
      onClose={onClose}
      onAction={(action) => {
        onClose()
        if (action === "activity" || action === "savings") void navigate(`/${action}`)
        else openMigrationDialog()
      }}
    />
  )
}
