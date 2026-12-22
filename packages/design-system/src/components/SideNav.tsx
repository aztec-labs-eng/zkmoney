import { CountBadge } from "./CountBadge"
import { forwardRef, useId, useState, type InputHTMLAttributes, type ReactNode } from "react"
import { Icon } from "./Icon"
import { ComingSoonPill } from "./Rows"

export interface SideNavProps {
  brand: ReactNode
  search?: ReactNode
  children: ReactNode
  bottom?: ReactNode
  footer?: ReactNode
  ariaLabel: string
  variant?: "rail" | "drawer"
  className?: string
}

export function SideNav({
  brand,
  search,
  children,
  bottom,
  footer,
  ariaLabel,
  variant = "rail",
  className,
}: SideNavProps) {
  return (
    <nav
      aria-label={ariaLabel}
      className={["zkm-side-nav", `zkm-side-nav--${variant}`, className].filter(Boolean).join(" ")}
    >
      <div className="zkm-side-nav__brand">{brand}</div>
      {search}
      <hr className="zkm-side-nav__rule" />
      <div className="zkm-side-nav__body">
        <div className="zkm-side-nav__items">{children}</div>
        {(bottom || footer) && (
          <div className="zkm-side-nav__bottom">
            {bottom}
            {footer}
          </div>
        )}
      </div>
    </nav>
  )
}

export interface SideNavItemProps {
  icon: string
  label: string
  selected?: boolean
  comingSoon?: string
  badge?: ReactNode
  count?: number
  countLabel?: string
  sub?: boolean
  onClick?: () => void
  testId?: string
}

export function SideNavItem({
  icon,
  label,
  selected = false,
  comingSoon,
  badge,
  count = 0,
  countLabel,
  sub = false,
  onClick,
  testId,
}: SideNavItemProps) {
  const countId = useId()
  const counted = count > 0
  return (
    <button
      type="button"
      className={[
        "zkm-btn-reset zkm-side-nav-item",
        sub && "zkm-side-nav-item--sub",
        selected && "zkm-side-nav-item--selected",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-current={selected ? "page" : undefined}
      aria-describedby={counted && countLabel ? countId : undefined}
      onClick={onClick}
      data-testid={testId}
    >
      <Icon name={icon} size={16} />
      <span className="zkm-side-nav-item__label">{label}</span>
      {comingSoon && <ComingSoonPill tone="neutral" label={comingSoon} />}
      {badge}
      {counted && (
        <span className="zkm-side-nav-item__count" aria-hidden>
          <CountBadge count={count} />
        </span>
      )}
      {counted && countLabel && (
        <span id={countId} hidden>
          {countLabel}
        </span>
      )}
    </button>
  )
}

export function SideNavGroupLabel({ children }: { children: ReactNode }) {
  return <div className="zkm-side-nav-label">{children}</div>
}

export interface SideNavExpandableProps {
  icon: string
  label: string
  selected?: boolean
  childSelected?: boolean
  onSelect: () => void
  collapsible?: boolean
  toggleLabel?: string
  children: ReactNode
  expanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
}

export function useSideNavExpanded(selected = false, childSelected = false) {
  const [expanded, setExpanded] = useState(true)
  const [current, setCurrent] = useState({ selected, childSelected })
  if (current.selected !== selected || current.childSelected !== childSelected) {
    setCurrent({ selected, childSelected })
    if (selected || childSelected) setExpanded(true)
  }
  return [expanded, setExpanded] as const
}

export function SideNavExpandable({
  icon,
  label,
  selected = false,
  childSelected = false,
  onSelect,
  collapsible = true,
  toggleLabel,
  children,
  expanded: heldExpanded,
  onExpandedChange,
}: SideNavExpandableProps) {
  const itemsId = useId()
  const [ownExpanded, setOwnExpanded] = useSideNavExpanded(selected, childSelected)
  const held = heldExpanded !== undefined && onExpandedChange !== undefined
  const expanded = held ? heldExpanded : ownExpanded
  const setExpanded = held ? onExpandedChange : setOwnExpanded
  const showSelected = selected || (childSelected && !expanded)
  const header = collapsible ? (
    <div
      className={[
        "zkm-side-nav-expandable__header",
        showSelected && "zkm-side-nav-expandable__header--selected",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <button
        type="button"
        className="zkm-btn-reset zkm-side-nav-expandable__select"
        aria-current={selected ? "page" : undefined}
        onClick={onSelect}
      >
        <Icon name={icon} size={16} />
        <span className="zkm-side-nav-item__label">{label}</span>
      </button>
      <button
        type="button"
        className="zkm-btn-reset zkm-side-nav-expandable__toggle"
        aria-expanded={expanded}
        aria-controls={itemsId}
        aria-label={toggleLabel}
        onClick={() => setExpanded(!expanded)}
      >
        <Icon name={expanded ? "chevron-down" : "chevron-right"} size={12} />
      </button>
    </div>
  ) : (
    <SideNavItem icon={icon} label={label} selected={selected} onClick={onSelect} />
  )
  return (
    <div className="zkm-side-nav-expandable">
      {header}
      <div
        id={itemsId}
        className="zkm-side-nav-expandable__items"
        hidden={collapsible && !expanded}
      >
        {children}
      </div>
    </div>
  )
}

export interface SideNavFooterCardProps {
  icon: string
  label: string
  onClick?: () => void
}

export function SideNavFooterCard({ icon, label, onClick }: SideNavFooterCardProps) {
  return (
    <button type="button" className="zkm-btn-reset zkm-side-nav-footer" onClick={onClick}>
      <span className="zkm-side-nav-footer__tile zkm-on-brand">
        <Icon name={icon} size={20} color="var(--ink)" />
      </span>
      <span className="zkm-side-nav-footer__label">{label}</span>
      <Icon name="arrow-up-right" size={16} className="zkm-side-nav-footer__arrow" />
    </button>
  )
}

export type SearchFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & {
  suffix?: ReactNode
  size?: "sm" | "md" | "lg"
  trailing?: ReactNode
  className?: string
}

export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField(
  { suffix, size = "md", trailing, className, ...inputProps },
  ref,
) {
  return (
    <label
      className={["zkm-search-field", size !== "md" && `zkm-search-field--${size}`, className]
        .filter(Boolean)
        .join(" ")}
    >
      <Icon name="search" size={18} className="zkm-search-field__glyph" />
      <input
        ref={ref}
        className="zkm-search-field__input"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        {...inputProps}
      />
      {suffix && <span className="zkm-search-field__suffix">{suffix}</span>}
      {trailing}
    </label>
  )
})

export interface SearchFieldButtonProps {
  label: string
  icon: string
  onClick: () => void
  iconOnly?: boolean
}

export function SearchFieldButton({
  label,
  icon,
  onClick,
  iconOnly = false,
}: SearchFieldButtonProps) {
  return (
    <button
      type="button"
      className={[
        "zkm-btn-reset zkm-pressable zkm-hover zkm-search-field__button",
        iconOnly && "zkm-search-field__button--icon",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={label}
      onClick={onClick}
    >
      <Icon name={icon} size={14} />
      {!iconOnly && <span className="zkm-search-field__button-label">{label}</span>}
    </button>
  )
}
