import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** C1, C2, C4, C5 and C8. Today's line on the step it stopped stands in for ZKM-1863's sheet. */
export function FailedScreen({ screen, actions }: BackupScreenProps<"failed">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
