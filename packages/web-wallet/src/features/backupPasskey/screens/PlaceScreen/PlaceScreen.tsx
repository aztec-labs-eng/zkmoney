import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** A3, where the backup lives. ZKM-1860 builds it; A2 routes here on a laptop. */
export function PlaceScreen({ screen, actions }: BackupScreenProps<"place">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
