import {
  BACKUP_ADD_SHEET_COPY,
  windowsHelloBackupWarning,
  type BackupAddOption,
} from "@obsidion/passkey-web"
import { SheetShell } from "@obsidion/web-ds"
import { BackupPlaceChoices } from "../../../identity/BackupPlaceChoices"
import { KeyWarningLine, StepsNote } from "../../../identity/PhoneSteps"
import { reportPlaceChosen } from "../../backupFunnel"
import type { BackupScreenProps } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/PlaceScreen/PlaceScreen.copy"

const picker = BACKUP_ADD_SHEET_COPY

/** In a key option's card: a key keeps the only copy. */
const keyHelp = ({ keyWarning }: BackupAddOption) =>
  keyWarning && <KeyWarningLine warning={keyWarning} testId="backup-add-key-warning" link />

/** A3: where the backup lives, another device first, and the button that creates it there. */
export function PlaceScreen({ screen, actions }: BackupScreenProps<"place">) {
  const { place, device, busy } = screen
  const option = place.options.find((o) => o.id === place.selected)
  // Windows Hello on Windows 10 gives no key, so this computer can't hold the backup there.
  const windows10 = option?.id === "computer" && device && windowsHelloBackupWarning(device)
  const advice = [...(option?.advice ?? []), ...(windows10 ? [windows10] : [])]
  return (
    <SheetShell
      hero="key"
      title={picker.pickerLabel}
      lead={place.lead}
      primary={{
        label: copy.add,
        onClick: () => {
          reportPlaceChosen({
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
      <BackupPlaceChoices
        options={place.options}
        selected={place.selected}
        onPick={actions.pick}
        disabled={busy}
        help={keyHelp}
      />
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
