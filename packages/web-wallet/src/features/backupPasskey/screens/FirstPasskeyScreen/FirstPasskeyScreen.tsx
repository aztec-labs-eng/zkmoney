import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** B4, signed in with the backup. Today's line on the step it stopped stands in for ZKM-1861's sheet. */
export function FirstPasskeyScreen({ screen, actions }: BackupScreenProps<"firstPasskey">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
