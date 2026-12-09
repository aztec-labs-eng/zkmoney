import { GlassCircleButton, Icon } from "@obsidion/web-ds"
import copy from "./CornerButton.copy"
import styles from "./CornerButton.module.css"

const GLYPH = "rgba(var(--ink-rgb), 0.6)"
/** The chevron and the × each fill about half their box, so the two match by eye. */
const GLYPH_SIZE = { back: 16, close: 18 }

/** A flow card's back or close disc. */
export function CornerButton({
  kind,
  label,
  onClick,
}: {
  kind: "back" | "close"
  /** Defaults to "Back" or "Close". */
  label?: string
  onClick: () => void
}) {
  return (
    <GlassCircleButton
      size={30}
      className={styles.disc}
      ariaLabel={label ?? copy[kind]}
      onClick={onClick}
    >
      <Icon
        name={kind === "back" ? "chevron-left" : "x"}
        size={GLYPH_SIZE[kind]}
        // A square box keeps the glyph centered whatever its viewBox.
        style={{ width: GLYPH_SIZE[kind], height: GLYPH_SIZE[kind] }}
        strokeWidth={2.2}
        color={GLYPH}
      />
    </GlassCircleButton>
  )
}
