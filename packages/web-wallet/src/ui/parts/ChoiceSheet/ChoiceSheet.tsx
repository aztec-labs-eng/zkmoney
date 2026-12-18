import type { ReactNode } from "react"
import { IconCircle, RowChevron, SettingsRow, TopNavIconButton } from "@obsidion/web-ds"
import styles from "./ChoiceSheet.module.css"

/** One way forward on a choice sheet. */
export interface Choice {
  icon: string
  label: string
  description?: ReactNode
  onClick: () => void
}

/**
 * A sheet's first step that picks between a few ways forward, as Paper p-Q-5 a2JZI draws Add a way
 * to pay: the title with a close button beside it, over a card of rows with a square glyph and a
 * chevron. It is the sheet's content; the caller's `Modal` holds it.
 */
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
