import { ProtectionLevelText, RowChevron, SettingsRow, StatusBadge } from "@zkmoney/design-system"
import { selectAddBadge } from "@zkmoney/wallet-features/flows/backupPasskey/backupScreen"
import { fmt } from "../../../lib/fmt"
import { useBackupRotation } from "@zkmoney/wallet-features/flows/backupPasskey/useBackupRotations"
import { useSession } from "../../../session/session"
import { useStore } from "@zkmoney/front-core/react"
import levels from "@zkmoney/wallet-features/identity/protectionLevels.copy"
import { useProtection } from "../useProtection"
import copy from "@zkmoney/wallet-features/backupPasskey/PasskeysRow/PasskeysRow.copy"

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
    <SettingsRow
      icon="passkey"
      label={copy.label}
      description={synced}
      onClick={onClick}
      trailing={
        <>
          {addBadge ? (
            <StatusBadge label={copy.addBadge[addBadge]} badgeStyle="pending" />
          ) : (
            protection?.row === "level" && (
              <ProtectionLevelText level={protection.level}>
                {fmt(copy.passkeysProtection, { level: levels[protection.level] })}
              </ProtectionLevelText>
            )
          )}
          <RowChevron />
        </>
      }
    />
  )
}
