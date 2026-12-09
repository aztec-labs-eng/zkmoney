import { Icon, type IconName } from "./Icon"

export type TileBadgeState = "progress" | "failed" | "waiting" | "brand"

export interface TileBadgeProps {
  /**
   * "progress" a turning crescent, "failed" a cross, "waiting" a clock for an entry that waits on the
   * user, "brand" a direction glyph (`icon`) on the brand gradient.
   */
  state: TileBadgeState
  /** The glyph of a "brand" badge, such as "tray-withdraw". */
  icon?: IconName
  /** The badge for screen readers, such as "In progress". Without it the badge is hidden from them. */
  label?: string
}

/**
 * The mark on the corner of an activity tile or avatar (Figma 2601:52619): an 18px disc in a 2px ring
 * of the page's color, 2px past the tile's bottom-right corner. Place it inside a positioned 44px tile.
 */
export function TileBadge({ state, icon, label }: TileBadgeProps) {
  return (
    <span
      className={`zkm-tile-badge zkm-tile-badge--${state}`}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {state === "failed" ? (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path
            d="M3 3l6 6M9 3l-6 6"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      ) : state === "waiting" ? (
        <Icon name="clock" size={18} />
      ) : state === "brand" ? (
        icon && <Icon name={icon} size={12} />
      ) : (
        <span className="zkm-spinner-icon">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path
              d="M10.5 6A4.5 4.5 0 1 1 6 1.5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </span>
      )}
    </span>
  )
}
