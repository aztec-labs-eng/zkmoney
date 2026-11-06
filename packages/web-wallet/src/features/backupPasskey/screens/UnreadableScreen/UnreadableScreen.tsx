import { SheetShell } from "@obsidion/web-ds"
import { backupPasskeySettingsEnabled } from "../../../../config/features"
import { panelCopy } from "../../backupPasskeyCopy"
import { BackupStandIn } from "../../BackupPasskeyPanel"
import type { BackupRead, BackupScreenProps } from "../../backupScreen"
import copy from "./UnreadableScreen.copy"

const RETRY_IDS: Record<BackupRead, string> = {
  keys: "backup-keys-retry",
  records: "backup-store-retry",
  deps: "backup-deps-retry",
  entry: "backup-entry-retry",
}

/**
 * B3, a read that failed: what did not load, that nothing changed, and a retry. Only the add's own
 * read has a screen to close back to. With the flag off, a key or record read keeps today's line.
 */
export function UnreadableScreen({ screen, actions }: BackupScreenProps<"unreadable">) {
  if (!backupPasskeySettingsEnabled) return <BackupStandIn screen={screen} actions={actions} />
  const { read } = screen
  return (
    <SheetShell
      hero="error"
      title={copy.title[read]}
      lead={copy.lead}
      primary={{
        label: copy.tryAgain,
        onClick: () => actions.retryRead(read),
        testId: RETRY_IDS[read],
      }}
      {...(read === "entry" && {
        secondary: { label: copy.close, onClick: () => actions.start() },
      })}
    >
      {screen.cancelled && (
        <p className="ww-sheet__note" data-testid="backup-cancelled">
          {panelCopy.cancelled} {panelCopy.leftoverPasskey}
        </p>
      )}
    </SheetShell>
  )
}
