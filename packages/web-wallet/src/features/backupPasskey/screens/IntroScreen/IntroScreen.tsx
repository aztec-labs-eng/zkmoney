import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** A2, before the add starts, from A1's button. No stand-in: today's add row starts it. */
export function IntroScreen({ screen, actions }: BackupScreenProps<"intro">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
