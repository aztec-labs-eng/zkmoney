import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** Funding that has to go back: today's recovery card. */
export function RecoveryScreen({ screen, actions }: BackupScreenProps<"recovery">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
