import { useState } from "react"
import { bestEffort } from "@obsidion/core/errors"
import { AlertBadge, NudgeCard } from "@obsidion/web-ds"
import { useSession } from "../../../session/session"
import { PasskeysSheet } from "../../../ui/PasskeysSheet/PasskeysSheet"
import { useBackupNudge, useHomeNudge } from "../useBackupNudge"
import copy from "./BackupNudge.copy"
import styles from "./BackupNudge.module.css"

/**
 * Home's card: approve a waiting add's last step, or add a backup passkey. Each opens the Passkeys
 * sheet, which shows the add's current step.
 */
export function HomeBackupNudge() {
  const nudge = useHomeNudge()
  const nudges = useSession().backupNudges
  const [sheet, setSheet] = useState(false)
  const open = () => setSheet(true)
  return (
    <>
      {nudge && (
        <div
          className={styles.card}
          data-testid="backup-nudge"
          aria-live={nudge.kind === "finish" ? "polite" : undefined}
        >
          {nudge.kind === "finish" ? (
            <NudgeCard
              title={copy.finish.title}
              body={copy.finish.body}
              action={{ label: copy.finish.approve, onClick: open }}
            />
          ) : (
            <NudgeCard
              title={copy[nudge.kind].title}
              body={copy[nudge.kind].body}
              action={{ label: copy.add, onClick: open }}
              dismissLabel={copy.notNow}
              onDismiss={() => {
                if (nudge.kind === "oneDevice") nudges?.hideForPage()
                else if (nudges)
                  void bestEffort("unknown", nudges.putOffUntilAbove(nudge.threshold))
              }}
            />
          )}
        </div>
      )}
      {/* Stays open once the add it starts saves its record and the card steps aside. */}
      {sheet && <PasskeysSheet onClose={() => setSheet(false)} />}
    </>
  )
}

/** Settings' card under the avatar, while the account has one passkey. */
export function SettingsBackupNudge() {
  const nudge = useBackupNudge()
  const [sheet, setSheet] = useState(false)
  return (
    <>
      {nudge && (
        <div className={styles.card} data-testid="backup-nudge">
          <NudgeCard
            title={copy[nudge].title}
            body={copy[nudge].body}
            action={{ label: copy.add, onClick: () => setSheet(true) }}
          />
        </div>
      )}
      {sheet && <PasskeysSheet onClose={() => setSheet(false)} />}
    </>
  )
}

/** The "!" on Settings and its Passkeys row while the account has one passkey. */
export function BackupNudgeBadge({ className }: { className?: string }) {
  return useBackupNudge() ? <AlertBadge label={copy.badge} className={className} /> : null
}
