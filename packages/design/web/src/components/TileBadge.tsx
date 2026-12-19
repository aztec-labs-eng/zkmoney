import { Icon, type IconName } from "./Icon"

export type TileBadgeState = "progress" | "failed" | "waiting" | "recovery" | "brand"

export interface TileBadgeProps {
  /**
   * "progress" a turning notched circle, "failed" a cross, "waiting" a clock for an entry that waits,
   * "recovery" a warning triangle for one that needs recovering, "brand" a direction glyph (`icon`)
   * on the brand gradient.
   */
  state: TileBadgeState
  /** The glyph of a "brand" badge, such as "tray-withdraw". */
  icon?: IconName
  /** The badge for screen readers, such as "In progress". Without it the badge is hidden from them. */
  label?: string
}

/** The 12px status glyphs Paper p-7-0 c24LX draws on the badge, on a 256 grid. */
const GLYPH = {
  progress:
    "M236,128a108,108,0,0,1-216,0c0-42.52,24.73-81.34,63-98.9A12,12,0,1,1,93,50.91C63.24,64.57,44,94.83,44,128a84,84,0,0,0,168,0c0-33.17-19.24-63.43-49-77.09A12,12,0,1,1,173,29.1C211.27,46.66,236,85.48,236,128Z",
  failed:
    "M208.49,191.51a12,12,0,0,1-17,17L128,145,64.49,208.49a12,12,0,0,1-17-17L111,128,47.51,64.49a12,12,0,0,1,17-17L128,111l63.51-63.52a12,12,0,0,1,17,17L145,128Z",
  waiting:
    "M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm64-88a8,8,0,0,1-8,8H128a8,8,0,0,1-8-8V72a8,8,0,0,1,16,0v48h48A8,8,0,0,1,192,128Z",
  recovery:
    "M236.8,188.09,149.35,36.22h0a24.76,24.76,0,0,0-42.7,0L19.2,188.09a23.51,23.51,0,0,0,0,23.72A24.35,24.35,0,0,0,40.55,224h174.9a24.35,24.35,0,0,0,21.33-12.19A23.51,23.51,0,0,0,236.8,188.09ZM222.93,203.8a8.5,8.5,0,0,1-7.48,4.2H40.55a8.5,8.5,0,0,1-7.48-4.2,7.59,7.59,0,0,1,0-7.72L120.52,44.21a8.75,8.75,0,0,1,15,0l87.45,151.87A7.59,7.59,0,0,1,222.93,203.8ZM120,144V104a8,8,0,0,1,16,0v40a8,8,0,0,1-16,0Zm20,36a12,12,0,1,1-12-12A12,12,0,0,1,140,180Z",
} as const

function Glyph({ path }: { path: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 256 256" aria-hidden="true">
      <path d={path} fill="currentColor" />
    </svg>
  )
}

/**
 * The mark on the corner of an activity tile or avatar (Paper p-7-0 c24LX): an 18px disc in a 2px ring
 * of the row's color, 4px past the tile's bottom-right corner. Place it inside a positioned 40px tile.
 */
export function TileBadge({ state, icon, label }: TileBadgeProps) {
  return (
    <span
      className={`zkm-tile-badge zkm-tile-badge--${state}`}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {state === "brand" ? (
        icon && <Icon name={icon} size={12} />
      ) : state === "progress" ? (
        <span className="zkm-spinner-icon">
          <Glyph path={GLYPH.progress} />
        </span>
      ) : (
        <Glyph path={GLYPH[state]} />
      )}
    </span>
  )
}
