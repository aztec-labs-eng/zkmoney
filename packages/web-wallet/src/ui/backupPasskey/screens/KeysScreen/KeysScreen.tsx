import { InfoBox, KeyStatusRow, PrimaryGradientButton, SheetCard } from "@obsidion/web-ds"
import { backupPasskeySettingsEnabled } from "../../../../config/features"
import { fmt } from "../../../../lib/fmt"
import { usdFromCents } from "../../../parts/format"
import { KeysHead } from "../KeysHead/KeysHead"
import { addCost } from "@obsidion/wallet-features/backupPasskey/backupCost"
import { reportAddTapped } from "@obsidion/wallet-features/flows/backupPasskey/backupFunnel"
import { panelCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import type {
  BackupKey,
  BackupScreenProps,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/KeysScreen/KeysScreen.copy"
import styles from "./KeysScreen.module.css"
import { useSession } from "../../../../session/session"

/**
 * The user's name for the key and its manager. Signing this session doesn't place a key on this
 * device: a phone over QR signs it too.
 */
const keyDetail = (key: BackupKey): string =>
  [key.name, key.provider].filter(Boolean).join(" · ") ||
  (key.signsHere ? copy.current : copy.added)

/** A1: the account's protection, its keys, and the button that starts the add. */
export function KeysScreen({ screen, actions }: BackupScreenProps<"keys">) {
  const { keys, count, add, busy, cost, eta } = screen
  const { telemetry } = useSession().page.platform
  // Without the redesign the modal lists these keys itself.
  if (!backupPasskeySettingsEnabled)
    return screen.cancelled ? (
      <p className="ww-sheet__note" data-testid="backup-cancelled">
        {`${panelCopy.cancelled} ${panelCopy.leftoverPasskey}`}
      </p>
    ) : null
  return (
    <div className={styles.screen}>
      <KeysHead passkeys={Math.max(1, count)} />
      {screen.cancelled && <InfoBox title={copy.cancelled}>{panelCopy.leftoverPasskey}</InfoBox>}
      {keys.length === 0 ? (
        // An account not registered yet: its keys aren't on the chain to list.
        <p className={`ww-sheet__note ${styles.note}`}>{copy.unregistered}</p>
      ) : (
        <SheetCard label={copy.onAccount}>
          {keys.map((key) => (
            <KeyStatusRow
              key={key.pubkeyHex}
              name={copy.roles[key.role]}
              detail={keyDetail(key)}
              status="added"
            />
          ))}
        </SheetCard>
      )}
      {add.kind !== "none" && (
        <div className={styles.add}>
          <PrimaryGradientButton
            title={copy.add}
            isLoading={screen.starting === true || busy}
            onClick={() => {
              reportAddTapped(telemetry, add)
              actions.start("intro")
            }}
            testId="backup-start"
          />
          {cost && eta !== undefined && (
            <p className={styles.addNote} data-testid="backup-add-note">
              {fmt(copy.addNote, {
                minutes: Math.ceil(eta / 60),
                amount: usdFromCents(addCost(cost.funding).fee),
              })}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
