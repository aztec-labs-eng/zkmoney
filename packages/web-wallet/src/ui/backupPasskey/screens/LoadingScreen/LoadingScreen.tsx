import type { BackupScreenProps } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { BackupStandIn } from "../../BackupPasskeyPanel"

export function LoadingScreen({ screen, actions }: BackupScreenProps<"loading">) {
  return <BackupStandIn screen={screen} actions={actions} />
}
