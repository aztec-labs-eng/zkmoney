import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** A3, where the backup lives, from A2 on a laptop. No stand-in: today's picker is on A1. */
export function PlaceScreen({ screen, actions }: BackupScreenProps<"place">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
