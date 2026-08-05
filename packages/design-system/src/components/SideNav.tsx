import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface SideNavItem {
  key: string
  label: string
  icon: string
  badge?: string
}

export interface SideNavProps {
  brand?: ReactNode
  items: SideNavItem[]
  activeKey: string
  onSelect: (key: string) => void
  footer?: ReactNode
  /** Force the 72px icon rail (labels hidden). */
  collapsed?: boolean
  className?: string
}

/**
 * Desktop vertical nav rail: brand slot, nav items, spacer, footer slot.
 * `collapsed` switches to the 72px icon rail; toggle it from a matchMedia
 * hook (or a wrapper class re-applying `zkm-sidenav--collapsed`) to respond
 * to viewport width.
 */
export function SideNav({
  brand,
  items,
  activeKey,
  onSelect,
  footer,
  collapsed = false,
  className,
}: SideNavProps) {
  return (
    <nav
      className={["zkm-sidenav", collapsed && "zkm-sidenav--collapsed", className]
        .filter(Boolean)
        .join(" ")}
    >
      {brand && <div className="zkm-sidenav__brand">{brand}</div>}
      {items.map((item) => {
        const active = item.key === activeKey
        return (
          <button
            key={item.key}
            type="button"
            className={["zkm-btn-reset zkm-sidenav__item", active && "zkm-sidenav__item--active"]
              .filter(Boolean)
              .join(" ")}
            aria-current={active ? "page" : undefined}
            title={collapsed ? item.label : undefined}
            onClick={() => onSelect(item.key)}
          >
            <Icon name={item.icon} size={18} />
            <span className="zkm-sidenav__label">{item.label}</span>
            {item.badge && <span className="zkm-sidenav__badge">{item.badge}</span>}
          </button>
        )
      })}
      <span className="zkm-sidenav__spacer" />
      {footer && <div className="zkm-sidenav__footer">{footer}</div>}
    </nav>
  )
}
