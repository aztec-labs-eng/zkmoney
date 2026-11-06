import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/**
 * B2, no route on this network: entered from A1's button, or raised over the step a missing route
 * stopped, where today's line stands in for ZKM-1861's sheet.
 */
export function UnavailableScreen({ screen, actions }: BackupScreenProps<"unavailable">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
