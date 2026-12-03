import { useId, type ReactNode } from "react"
import {
  BACKUP_ADD_SHEET_COPY,
  type BackupAddChoice,
  type BackupAddOption,
  type BackupAddOptions,
} from "@obsidion/passkey-web"
import { TextLink } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { PASSKEYS_DOCS_URL } from "../../../lib/links"
import { SIGN_UP_ICONS } from "../PhoneSteps"
import { SignUpChoiceSelect } from "../SignUpChoiceSelect"
import styles from "./BackupPlaceChoices.module.css"

const picker = BACKUP_ADD_SHEET_COPY

/**
 * Where a backup passkey may live, in the sign-up sheet's dropdown, over the help page's list of
 * managers.
 */
export function BackupPlaceChoices({
  place,
  selected,
  onPick,
  disabled,
  labelOf,
  help,
}: {
  place: Pick<BackupAddOptions, "options" | "signUpManager" | "signUpProvider">
  selected: BackupAddChoice
  onPick: (choice: BackupAddChoice) => void
  disabled?: boolean
  /** An option's label, where the screen has a better one than the option's own. */
  labelOf?: (option: BackupAddOption) => string | undefined
  /** Under the dropdown, for the chosen option. */
  help?: (option: BackupAddOption) => ReactNode
}) {
  const label = useId()
  const { options, signUpManager: manager, signUpProvider } = place
  const managerLine = !manager
    ? picker.manager.unnamed
    : signUpProvider === "1password"
    ? fmt(picker.manager.notNamed, { manager })
    : fmt(picker.manager.named, { manager })
  const chosen = options.find((o) => o.id === selected)
  const managers = options.find((o) => o.managersLink)?.managersLink
  return (
    <div className={styles.choices}>
      <span id={label} hidden>
        {picker.pickerLabel}
      </span>
      <SignUpChoiceSelect
        options={options.map((o) => ({
          id: o.id,
          icon: SIGN_UP_ICONS[o.id],
          label: labelOf?.(o) ?? o.label,
          description: o.description ?? managerLine,
        }))}
        selected={selected}
        onChange={onPick}
        labelledBy={label}
        disabled={disabled}
        testId="backup-place"
      />
      {chosen && help?.(chosen)}
      {managers && (
        <div className={styles.link}>
          <TextLink size={13} href={`${PASSKEYS_DOCS_URL}#${managers.anchor}`}>
            {managers.label}
          </TextLink>
        </div>
      )}
    </div>
  )
}
