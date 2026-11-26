import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface FilterPanelProps {
  title: string
  /** Lets a host dialog name itself by the title, as `Popover`'s `ariaLabelledBy`. */
  titleId?: string
  /** A back chevron before the title, as on the custom range step. */
  onBack?: () => void
  /** The back button's accessible name. Required with `onBack`. */
  backLabel?: string
  /** A text button at the end of the header, as "Reset". */
  action?: { label: string; onClick: () => void }
  /** `FilterSection`s; they scroll when the host is short. */
  children: ReactNode
  /** Under the sections, usually a full-width `PrimaryGradientButton` such as "Show results". */
  footer?: ReactNode
}

/** The filter layout a `Popover` and a phone sheet both host. It draws no surface or padding of its own. */
export function FilterPanel({
  title,
  titleId,
  onBack,
  backLabel,
  action,
  children,
  footer,
}: FilterPanelProps) {
  return (
    <div className="zkm-filter-panel">
      <div className="zkm-filter-panel__header">
        {onBack && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable zkm-filter-panel__back"
            aria-label={backLabel}
            onClick={onBack}
          >
            <Icon name="chevron-left" size={20} />
          </button>
        )}
        <h2 id={titleId} className="zkm-filter-panel__title">
          {title}
        </h2>
        {action && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable zkm-filter-panel__action"
            onClick={action.onClick}
          >
            {action.label}
          </button>
        )}
      </div>
      <div className="zkm-filter-panel__body">{children}</div>
      {footer && <div className="zkm-filter-panel__footer">{footer}</div>}
    </div>
  )
}
