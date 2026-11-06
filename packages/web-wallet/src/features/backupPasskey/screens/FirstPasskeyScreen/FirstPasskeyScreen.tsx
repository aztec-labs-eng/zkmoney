import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/**
 * B4, signed in with the backup: entered from A1's button, or raised over the step only the first
 * passkey can sign, where today's line stands in for ZKM-1861's sheet.
 */
export function FirstPasskeyScreen({ screen, actions }: BackupScreenProps<"firstPasskey">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
