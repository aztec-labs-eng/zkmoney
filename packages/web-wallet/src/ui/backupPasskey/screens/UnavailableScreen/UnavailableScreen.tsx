import { SheetShell } from "@obsidion/web-ds"
import type { BackupScreenProps } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/UnavailableScreen/UnavailableScreen.copy"

/**
 * B2, no route on this network: entered from A1's button, or raised over the step a missing route
 * stopped. Close leaves the sheet as its close button does.
 */
export function UnavailableScreen({ actions }: BackupScreenProps<"unavailable">) {
  return (
    <SheetShell
      hero="warning"
      title={copy.title}
      lead={copy.lead}
      primary={{
        label: copy.close,
        style: "plain",
        onClick: () => actions.close?.(),
        testId: "backup-unavailable-close",
      }}
    />
  )
}
