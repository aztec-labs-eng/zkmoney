import { Icon } from "./Icon"

export interface ClearButtonProps {
  /** The button's accessible name, as "Clear search" or "Remove Ada". */
  label: string
  onClick: () => void
  /** The glyph's size. Default 16. */
  size?: number
  className?: string
}

/**
 * The x that clears an input or removes a row's item. It is secondary until hovered, then primary,
 * with 4px of padding round the glyph so the target is a little larger than the glyph.
 */
export function ClearButton({ label, onClick, size = 16, className }: ClearButtonProps) {
  return (
    <button
      type="button"
      className={["zkm-btn-reset zkm-clear-button", className].filter(Boolean).join(" ")}
      aria-label={label}
      onClick={onClick}
    >
      <Icon name="x" size={size} />
    </button>
  )
}
