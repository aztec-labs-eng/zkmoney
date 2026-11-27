import { useId } from "react"
import {
  BACKUP_ADD_SHEET_COPY,
  windowsHelloBackupWarning,
  type BackupAddOption,
} from "@obsidion/passkey-web"
import { ChoiceCard, HelpHint, SheetLink, SheetShell } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { PASSKEYS_DOCS_URL } from "../../../../lib/links"
import { useSession } from "../../../../session/session"
import { StepsNote } from "../../../identity/PhoneSteps"
import { reportPlaceChosen } from "@obsidion/wallet-features/flows/backupPasskey/backupFunnel"
import type { BackupScreenProps } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/PlaceScreen/PlaceScreen.copy"
import styles from "./PlaceScreen.module.css"

const picker = BACKUP_ADD_SHEET_COPY

/** In an option's card, if it has one: the managers on the help page. */
function optionHelp({ managersLink }: BackupAddOption) {
  if (!managersLink) return null
  return (
    <SheetLink label={managersLink.label} href={`${PASSKEYS_DOCS_URL}#${managersLink.anchor}`} />
  )
}

/** Beside an option's title, if it can reach a key: what a key keeps. */
function keyHint({ keyWarning }: BackupAddOption) {
  if (!keyWarning) return undefined
  return (
    <HelpHint
      label={keyWarning.label}
      title={keyWarning.label}
      icon="question-circle"
      testId="backup-add-key-warning"
    >
      <span>{keyWarning.note}</span>
      {keyWarning.models && <span>{keyWarning.models}</span>}
    </HelpHint>
  )
}

/** A3: where the backup lives, another device first, and the button that creates it there. */
export function PlaceScreen({ screen, actions }: BackupScreenProps<"place">) {
  const { place, device, busy } = screen
  const { signUpManager: manager, signUpProvider } = place
  const group = useId()
  const { telemetry } = useSession().page.platform
  const option = place.options.find((o) => o.id === place.selected)
  // Windows Hello on Windows 10 gives no key, so this computer can't hold the backup there.
  const windows10 = option?.id === "computer" && device && windowsHelloBackupWarning(device)
  const advice = [...(option?.advice ?? []), ...(windows10 ? [windows10] : [])]
  const managerLine = !manager
    ? picker.manager.unnamed
    : signUpProvider === "1password"
    ? fmt(picker.manager.notNamed, { manager })
    : fmt(picker.manager.named, { manager })
  return (
    <SheetShell
      hero="key"
      title={picker.pickerLabel}
      lead={manager ? fmt(picker.pickerLead.named, { manager }) : picker.pickerLead.unnamed}
      primary={{
        label: copy.add,
        onClick: () => {
          reportPlaceChosen(telemetry, {
            choice: place.selected,
            opened: screen.opened,
            options: place.options.length,
            windows10Warning: !!windows10,
          })
          actions.add(place.selected)
        },
        loading: busy,
        testId: "backup-add",
      }}
    >
      <div role="radiogroup" aria-label={picker.pickerLabel} className={styles.choices}>
        {place.options.map((o) => (
          <ChoiceCard
            key={o.id}
            name={group}
            value={o.id}
            checked={o.id === place.selected}
            onChange={() => actions.pick(o.id)}
            label={o.label}
            description={o.description ?? managerLine}
            {...(o.badge && { badge: picker[o.badge] })}
            hint={keyHint(o)}
            disabled={busy}
          >
            {optionHelp(o)}
          </ChoiceCard>
        ))}
      </div>
      {advice.length > 0 && (
        <div className="ww-phone-steps__advice" data-testid="backup-add-advice">
          {advice.map((text) => (
            <StepsNote key={text}>{text}</StepsNote>
          ))}
        </div>
      )}
    </SheetShell>
  )
}
