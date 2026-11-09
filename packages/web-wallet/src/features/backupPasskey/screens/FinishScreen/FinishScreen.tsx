import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** A6 and C7. Today's panel stands in for ZKM-1862's sheet. */
export function FinishScreen({ screen, actions }: BackupScreenProps<"finish">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
