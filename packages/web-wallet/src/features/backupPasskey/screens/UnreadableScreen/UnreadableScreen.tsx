import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** B3, a read that failed. Today's retry line stands in for ZKM-1861's sheet. */
export function UnreadableScreen({ screen, actions }: BackupScreenProps<"unreadable">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
