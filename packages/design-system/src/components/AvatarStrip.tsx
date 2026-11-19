import type { ReactNode } from "react"

export interface AvatarStripItem {
  id: string
  /** Under the avatar, such as "@alex" or "Rainbow". */
  label: string
  /** A 56px avatar, such as `ContactAvatar size={56}`. */
  avatar: ReactNode
  onClick: () => void
  testId?: string
}

export interface AvatarStripProps {
  items: readonly AvatarStripItem[]
  ariaLabel: string
  className?: string
}

/** A row of tappable avatars over their names, as New payment's Recent. */
export function AvatarStrip({ items, ariaLabel, className }: AvatarStripProps) {
  return (
    <ul
      className={["zkm-avatar-strip", className].filter(Boolean).join(" ")}
      aria-label={ariaLabel}
    >
      {items.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable zkm-avatar-strip__item"
            onClick={item.onClick}
            data-testid={item.testId}
          >
            {item.avatar}
            <span className="zkm-avatar-strip__label">{item.label}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
