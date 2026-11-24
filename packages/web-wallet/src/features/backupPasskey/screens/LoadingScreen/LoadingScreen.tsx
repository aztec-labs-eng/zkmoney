import type { BackupScreenProps } from "@obsidion/wallet-features/engine/backupPasskey/backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** A read the backup area waits on. */
export function LoadingScreen({ screen, actions }: BackupScreenProps<"loading">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
