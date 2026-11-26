import { useState } from "react"
import { AlertBadge, NudgeCard, StatusBadge } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { PasskeysSheet } from "../../../ui/PasskeysSheet/PasskeysSheet"
import { Opened } from "../../../ui/useScreenFlow"
import { AccountHistorySheet } from "../AccountHistorySheet/AccountHistorySheet"
import {
  reportNudgeExit,
  reportNudgeShown,
  type NudgeSurface,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFunnel"
import type { HomeNudge } from "@obsidion/wallet-features/backupPasskey/backupReminder"
import { useBackupRotation } from "@obsidion/wallet-features/flows/backupPasskey/useBackupRotations"
import { selectAddBadge } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { minutes } from "../screens/AddTracker/AddTracker"
import {
  useBackupNudge,
  useHomeNudge,
} from "@obsidion/wallet-features/flows/backupPasskey/useBackupNudge"
import copy from "@obsidion/wallet-features/backupPasskey/BackupNudge/BackupNudge.copy"
import styles from "./BackupNudge.module.css"

/** A step under way: its card asks to go on, and can't be put off. */
const underWay = ({ kind }: HomeNudge) => kind !== "oneDevice" && kind !== "oneKey"

const actionLabel = ({ kind }: HomeNudge) => {
  switch (kind) {
    case "finish":
      return copy.finish.approve
    case "resume":
      return copy.resume.continue
    case "adding":
      return copy.adding.view
    case "moveFunds":
      return copy.moveFunds.continue
    default:
      return copy.add
  }
}

/** The network's card says the sheet's time left once read, or that the add is late. */
function bodyOf(nudge: HomeNudge) {
  if (nudge.kind !== "adding") return copy[nudge.kind].body
  if (nudge.delayed) return copy.adding.delayed
  if (nudge.leftMs === undefined) return copy.adding.body
  return nudge.leftMs > 0
    ? fmt(copy.adding.left, { minutes: minutes(nudge.leftMs) })
    : copy.adding.almost
}

function Card({
  nudge,
  surface,
  className,
  onOpen,
  onDismiss,
}: {
  nudge: HomeNudge
  surface: NudgeSurface
  className?: string
  onOpen: () => void
  onDismiss?: () => void
}) {
  const { telemetry } = useSession().page.platform
  return (
    <div
      className={[styles.card, className].filter(Boolean).join(" ")}
      data-testid="backup-nudge"
      data-kind={nudge.kind}
    >
      <Opened key={nudge.kind} fire={() => reportNudgeShown(telemetry, surface, nudge)} />
      {/* Announces a step change, not the network card's minute countdown. */}
      {underWay(nudge) && (
        <span className={styles.announce} aria-live="polite">
          {copy[nudge.kind].title}
        </span>
      )}
      <NudgeCard
        title={copy[nudge.kind].title}
        body={bodyOf(nudge)}
        action={{
          label: actionLabel(nudge),
          onClick: () => {
            reportNudgeExit(telemetry, surface, nudge, "open")
            onOpen()
          },
        }}
        dismissLabel={copy.notNow}
        onDismiss={
          onDismiss &&
          (() => {
            reportNudgeExit(telemetry, surface, nudge, "not_now")
            onDismiss()
          })
        }
      />
    </div>
  )
}

/**
 * Home's card: go on with a saved add at its step, go on with a move from the earlier address, or
 * add a backup passkey. The move opens Account history; the others open the Passkeys sheet, which
 * shows the add's current step.
 */
export function BackupNudge() {
  const { nudge, dismiss } = useHomeNudge(useSession())
  const [sheet, setSheet] = useState<"passkeys" | "history">()
  return (
    <>
      {nudge && (
        <Card
          nudge={nudge}
          surface="home"
          onOpen={() => setSheet(nudge.kind === "moveFunds" ? "history" : "passkeys")}
          onDismiss={underWay(nudge) ? undefined : dismiss}
        />
      )}
      {/* Stays open once the add it starts saves its record and the card turns to its step. */}
      {sheet === "passkeys" && (
        <PasskeysSheet from="home_card" onClose={() => setSheet(undefined)} />
      )}
      {sheet === "history" && <AccountHistorySheet onClose={() => setSheet(undefined)} />}
    </>
  )
}

/** Settings' card under the avatar, while the account's only passkey lives on one device. */
export function SettingsBackupNudge({ onAdd }: { onAdd: () => void }) {
  const nudge = useBackupNudge(useSession())
  if (nudge !== "oneDevice") return null
  return (
    <Card nudge={{ kind: nudge }} surface="settings" className={styles.settings} onOpen={onAdd} />
  )
}

/** Settings' Passkeys row while an add is saved: "Finish setup" while it is on its tracker. */
export function BackupAddBadge() {
  const badge = selectAddBadge(useBackupRotation(useSession()))
  return badge ? <StatusBadge label={copy[badge]} badgeStyle="pending" /> : null
}

/** The "!" on Settings and its Passkeys row while the account's only passkey lives on one device. */
export function BackupNudgeBadge({ className }: { className?: string }) {
  if (useBackupNudge(useSession()) !== "oneDevice") return null
  return <AlertBadge label={copy.badge} className={className} />
}
