import type { BackupScreenProps } from "@zkmoney/wallet-features/flows/backupPasskey/backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

/** A read the backup area waits on. */
export function LoadingScreen({ screen, actions }: BackupScreenProps<"loading">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
