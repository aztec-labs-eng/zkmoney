import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** B1, what holds the add, from A1's button. No stand-in: today's add row names the block. */
export function BlockedScreen({ screen, actions }: BackupScreenProps<"blocked">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
