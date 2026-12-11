import { InfoBox, SheetShell } from "@obsidion/web-ds"
import { panelCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import type {
  BackupRead,
  BackupScreenProps,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/UnreadableScreen/UnreadableScreen.copy"

const RETRY_IDS: Record<BackupRead, string> = {
  keys: "backup-keys-retry",
  records: "backup-store-retry",
  deps: "backup-deps-retry",
  entry: "backup-entry-retry",
}

/**
 * B3, a read that failed: what did not load, that nothing changed, and a retry. Only the add's own
 * read offers Close, which leaves the sheet.
 */
export function UnreadableScreen({ screen, actions }: BackupScreenProps<"unreadable">) {
  const { read } = screen
  const device = read === "records"
  return (
    <SheetShell
      hero="error"
      title={copy.title[read]}
      lead={device ? copy.lead.device : copy.lead.online}
      primary={{
        label: device ? copy.reload : copy.tryAgain,
        onClick: () => actions.retryRead(read),
        testId: RETRY_IDS[read],
      }}
      {...(read === "entry" && {
        secondary: {
          label: copy.close,
          onClick: () => actions.close?.(),
          testId: "backup-entry-close",
        },
      })}
    >
      {screen.cancelled && <InfoBox title={copy.cancelled}>{panelCopy.cancelledPasskey}</InfoBox>}
    </SheetShell>
  )
}
