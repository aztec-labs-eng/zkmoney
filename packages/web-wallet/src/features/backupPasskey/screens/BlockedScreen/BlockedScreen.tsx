import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** B1, what holds the add. ZKM-1861 builds it; A1's button routes here. */
export function BlockedScreen({ screen, actions }: BackupScreenProps<"blocked">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
