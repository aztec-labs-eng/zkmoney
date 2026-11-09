import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** A4, the pay step and C3. Today's panel stands in for ZKM-1862's sheet. */
export function ApproveScreen({ screen, actions }: BackupScreenProps<"approve">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
