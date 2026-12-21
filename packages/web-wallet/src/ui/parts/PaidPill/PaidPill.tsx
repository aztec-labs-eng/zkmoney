import { Icon, LiquidGlassPill } from "@obsidion/web-ds"
import styles from "./PaidPill.module.css"

/** The pill over a paid page: a tick, and what was paid. */
export function PaidPill({ label, mine }: { label: string; mine: boolean }) {
  return (
    <LiquidGlassPill
      className={styles.pill}
      label={label}
      iconLeading
      customIcon={
        <span className={mine ? styles.mineTick : styles.allTick}>
          <Icon name="check" size={14} />
        </span>
      }
      foreground="var(--text-primary)"
      fallbackFill="var(--surface-raised)"
      labelFontSize={15}
      horizontalPadding={16}
      verticalPadding={8}
      style={{ paddingLeft: 8 }}
    />
  )
}
