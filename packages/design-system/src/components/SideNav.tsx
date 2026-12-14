import { CountBadge } from "./CountBadge"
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
  /** Trailing node, such as a CountBadge. */
  badge?: ReactNode
  /** A count pill at the trailing edge, such as the open requests; hidden at zero. */
  count?: number
  /** What the count counts, read after the label, such as "3 open requests". */
  countLabel?: string
  /** A sub-entry under a SideNavExpandable: a 36px row, indented to the header's label. */
  sub?: boolean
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
  /** False drops the chevron: the sub-entries always show under a plain SideNavItem header. */
  collapsible?: boolean
  /** Accessible name of the chevron button; required while collapsible. */
  toggleLabel?: string
  /** SideNavItems with `sub`, shown under the header while expanded. */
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
  // Collapsed over a current sub-entry, the header carries the selection so the page stays located.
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
        <Icon name={expanded ? "arrow-down-s-line" : "chevron-right"} size={12} />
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

export type SearchFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & {
  /** Muted text after the input, such as ".zk.money". */
  suffix?: ReactNode
  /** "md", the default, is the 48px input a list or a dialog leads with, as the network and token
   *  picker's. "sm" is the navigation's 44px field; "lg" is the 56px capsule a page leads with, as
   *  Send's. */
  size?: "sm" | "md" | "lg"
  /** After the input, such as a `SearchFieldButton` that pastes or clears. */
  trailing?: ReactNode
  /** Applies to the field's frame; the other props reach the input. */
  className?: string
}

/** A search input with a leading magnifying glass and an optional trailing suffix or button. */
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
      <Icon name="magnifying-glass" size={18} className="zkm-search-field__glyph" />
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
  /** Shows only `icon` in a 40px circle; the label becomes the accessible name. */
  iconOnly?: boolean
}

/** The capsule inside a large `SearchField`, as "Paste", or the circle that clears it. On a phone the
 *  capsule drops its label to a circle too, so the placeholder keeps its room. */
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
