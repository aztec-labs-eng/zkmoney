import type { ReactNode } from "react"
import { IconCircle, RowChevron, SettingsRow, TopNavIconButton } from "@obsidion/web-ds"
import styles from "./ChoiceSheet.module.css"

export interface Choice {
  icon: string
  label: string
  description?: ReactNode
  onClick: () => void
}

export function ChoiceSheet({
  title,
  closeLabel,
  onClose,
  choices,
}: {
  title: string
  closeLabel: string
  onClose: () => void
  choices: readonly Choice[]
}) {
  return (
    <>
      <div className={styles.head}>
        <span className="zkm-type-title-sm">{title}</span>
        <TopNavIconButton variant="sheet" icon="x" ariaLabel={closeLabel} onClick={onClose} />
      </div>
      <div className="ww-contacts__group ww-lined-list">
        {choices.map((choice) => (
          <SettingsRow
            key={choice.label}
            leading={<IconCircle name={choice.icon} size={40} glyphSize={20} square />}
            label={choice.label}
            labelSize={16}
            description={choice.description}
            trailing={<RowChevron />}
            className="zkm-hover"
            onClick={choice.onClick}
          />
        ))}
      </div>
    </>
  )
}
