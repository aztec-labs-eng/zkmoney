import { useId, type ReactNode } from "react"
import {
  BACKUP_ADD_SHEET_COPY,
  type BackupAddChoice,
  type BackupAddOption,
} from "@obsidion/passkey-web"
import { ChoiceCard, TextLink } from "@obsidion/web-ds"
import { PASSKEYS_DOCS_URL } from "../../lib/links"
import styles from "./BackupPlaceChoices.module.css"

const picker = BACKUP_ADD_SHEET_COPY

/** Where a backup passkey may live, one picked, over the help page's list of managers. */
export function BackupPlaceChoices({
  options,
  selected,
  onPick,
  disabled,
  labelOf,
  help,
}: {
  options: readonly BackupAddOption[]
  selected: BackupAddChoice
  onPick: (choice: BackupAddChoice) => void
  disabled?: boolean
  /** An option's label, where the screen has a better one than the option's own. */
  labelOf?: (option: BackupAddOption) => string | undefined
  /** Inside an option's card, under its description. */
  help?: (option: BackupAddOption) => ReactNode
}) {
  const group = useId()
  const managers = options.find((o) => o.managersLink)?.managersLink
  return (
    <div role="radiogroup" aria-label={picker.pickerLabel} className={styles.choices}>
      {options.map((o) => (
        <ChoiceCard
          key={o.id}
          name={group}
          value={o.id}
          checked={o.id === selected}
          onChange={() => onPick(o.id)}
          label={labelOf?.(o) ?? o.label}
          description={o.description}
          {...(o.badge && { badge: picker[o.badge] })}
          disabled={disabled}
        >
          {help?.(o)}
        </ChoiceCard>
      ))}
      {managers && (
        <TextLink
          size={13}
          href={`${PASSKEYS_DOCS_URL}#${managers.anchor}`}
          className={styles.link}
        >
          {managers.label}
        </TextLink>
      )}
    </div>
  )
}
