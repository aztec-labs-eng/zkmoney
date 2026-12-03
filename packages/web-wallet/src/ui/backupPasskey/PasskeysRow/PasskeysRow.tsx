import { MenuListRow, ProtectionLevelText, StatusBadge } from "@obsidion/web-ds"
import { selectAddBadge } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { fmt } from "../../../lib/fmt"
import { useBackupRotation } from "@obsidion/wallet-features/flows/backupPasskey/useBackupRotations"
import { useSession } from "../../../session/session"
import { useStore } from "@obsidion/front-core/react"
import levels from "@obsidion/wallet-features/identity/protectionLevels.copy"
import { useProtection } from "../useProtection"
import copy from "@obsidion/wallet-features/backupPasskey/PasskeysRow/PasskeysRow.copy"

/** Settings' Passkeys row: a saved add's badge, else the account's protection. */
export function PasskeysRow({ onClick }: { onClick: () => void }) {
  const session = useSession()
  const addBadge = selectAddBadge(useBackupRotation(session), useStore(session.operations.view))
  const protection = useProtection()
  const synced =
    !addBadge && protection?.row === "manager"
      ? fmt(copy.passkeysSynced, { manager: protection.manager, level: levels[protection.level] })
      : undefined

  return (
    <MenuListRow
      icon="passkey"
      title={copy.label}
      subtitle={
        synced ??
        (!addBadge && protection?.row === "level" ? (
          <ProtectionLevelText level={protection.level}>
            {fmt(copy.passkeysProtection, { level: levels[protection.level] })}
          </ProtectionLevelText>
        ) : undefined)
      }
      wrap
      onClick={onClick}
      value={
        addBadge ? <StatusBadge label={copy.addBadge[addBadge]} badgeStyle="pending" /> : undefined
      }
    />
  )
}
