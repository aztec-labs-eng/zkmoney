import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** B2, no route on this network. Today's line on the step it stopped stands in for ZKM-1861's sheet. */
export function UnavailableScreen({ screen, actions }: BackupScreenProps<"unavailable">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
