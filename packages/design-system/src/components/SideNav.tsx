import { forwardRef, useId, useState, type InputHTMLAttributes, type ReactNode } from "react"
import { Icon } from "./Icon"
import { ComingSoonPill } from "./Rows"

export interface SideNavProps {
  brand: ReactNode
  search?: ReactNode
  /** The top entries: SideNavItem, SideNavGroupLabel, SideNavExpandable. */
  children: ReactNode
  /** Entries pinned to the bottom, such as Activity and Contacts. */
  bottom?: ReactNode
  /** Last in the column, under `bottom`: a SideNavFooterCard. */
  footer?: ReactNode
  ariaLabel: string
  /** "rail" is the 300px column beside the content; "drawer" fills a phone dialog. */
  variant?: "rail" | "drawer"
  className?: string
}

/** The shell's side navigation: brand, search, a rule, the entries, then pinned bottom entries. */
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
  /** Label of a neutral ComingSoonPill at the trailing edge. */
  comingSoon?: string
  /** Trailing node, such as an AlertBadge. */
  badge?: ReactNode
  onClick?: () => void
  testId?: string
}

/** One navigation entry: a 16px glyph and a label; the selected entry is the current page. */
export function SideNavItem({
  icon,
  label,
  selected = false,
  comingSoon,
  badge,
  onClick,
  testId,
}: SideNavItemProps) {
  return (
    <button
      type="button"
      className={["zkm-btn-reset zkm-side-nav-item", selected && "zkm-side-nav-item--selected"]
        .filter(Boolean)
        .join(" ")}
      aria-current={selected ? "page" : undefined}
      onClick={onClick}
      data-testid={testId}
    >
      <Icon name={icon} size={16} />
      <span className="zkm-side-nav-item__label">{label}</span>
      {comingSoon && <ComingSoonPill tone="neutral" label={comingSoon} />}
      {badge}
    </button>
  )
}

/** A muted heading over a group of entries, such as "Accounts". */
export function SideNavGroupLabel({ children }: { children: ReactNode }) {
  return <div className="zkm-side-nav-label">{children}</div>
}

export interface SideNavExpandableProps {
  icon: string
  label: string
  /** The header's own page is current. */
  selected?: boolean
  /** One of the sub-entries' pages is current. */
  childSelected?: boolean
  onSelect: () => void
  /** Accessible name of the chevron button. */
  toggleLabel: string
  /** SideNavItems shown under the header while expanded. */
  children: ReactNode
  /** With `onExpandedChange`, the open state from `useSideNavExpanded` held by the caller, so it
   * survives the entry remounting. Without it the entry holds its own. */
  expanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
}

/** A SideNavExpandable's open state: open at first, and reopened whenever its page or a
 * sub-entry's becomes current; the chevron wins until then. */
export function useSideNavExpanded(selected = false, childSelected = false) {
  const [expanded, setExpanded] = useState(true)
  const [current, setCurrent] = useState({ selected, childSelected })
  if (current.selected !== selected || current.childSelected !== childSelected) {
    setCurrent({ selected, childSelected })
    if (selected || childSelected) setExpanded(true)
  }
  return [expanded, setExpanded] as const
}

/**
 * An entry with sub-entries: the label opens the section, the chevron shows or hides its entries.
 * It opens whenever its page or a sub-entry's becomes current, and the chevron wins until then.
 */
export function SideNavExpandable({
  icon,
  label,
  selected = false,
  childSelected = false,
  onSelect,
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
  // Collapsed over a current sub-entry, the header carries the selection so the page stays located.
  const showSelected = selected || (childSelected && !expanded)
  return (
    <div className="zkm-side-nav-expandable">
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
          <Icon name={icon} size={20} />
          <span className="zkm-side-nav-expandable__label">{label}</span>
        </button>
        <button
          type="button"
          className="zkm-btn-reset zkm-side-nav-expandable__toggle"
          aria-expanded={expanded}
          aria-controls={itemsId}
          aria-label={toggleLabel}
          onClick={() => setExpanded(!expanded)}
        >
          <Icon name={expanded ? "arrow-up-s-line" : "arrow-down-s-line"} size={20} />
        </button>
      </div>
      <div id={itemsId} className="zkm-side-nav-expandable__items" hidden={!expanded}>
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

/** The card at the foot of the side navigation, such as "Give feedback": a brand tile, a label and an outward arrow. */
export function SideNavFooterCard({ icon, label, onClick }: SideNavFooterCardProps) {
  return (
    <button type="button" className="zkm-btn-reset zkm-side-nav-footer" onClick={onClick}>
      <span className="zkm-side-nav-footer__tile zkm-on-brand">
        <Icon name={icon} size={20} color="var(--ink)" />
      </span>
      <span className="zkm-side-nav-footer__label">{label}</span>
      <Icon name="arrow-right-up-line" size={16} className="zkm-side-nav-footer__arrow" />
    </button>
  )
}

export type SearchFieldProps = InputHTMLAttributes<HTMLInputElement> & {
  /** Muted text after the input, such as ".zk.money". */
  suffix?: ReactNode
  /** Applies to the field's frame; the other props reach the input. */
  className?: string
  /** "pill": the 56px capsule with no glyph, as New payment's recipient field. Default "default". */
  variant?: "default" | "pill"
  /** A control at the end, such as a Paste or Clear `PillButton`. */
  trailing?: ReactNode
}

/** A search input with a leading magnifying glass and an optional trailing suffix. */
export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField(
  { suffix, className, variant = "default", trailing, ...inputProps },
  ref,
) {
  const pill = variant === "pill"
  return (
    <label
      className={["zkm-search-field", pill && "zkm-search-field--pill", className]
        .filter(Boolean)
        .join(" ")}
    >
      {!pill && <Icon name="magnifying-glass" size={18} className="zkm-search-field__glyph" />}
      <input ref={ref} className="zkm-search-field__input" {...inputProps} />
      {suffix && <span className="zkm-search-field__suffix">{suffix}</span>}
      {trailing}
    </label>
  )
})
