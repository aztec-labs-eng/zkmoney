import type { BackupScreenProps } from "../../backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** A2, before the add starts. ZKM-1860 builds it; A1's button routes here. */
export function IntroScreen({ screen, actions }: BackupScreenProps<"intro">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
