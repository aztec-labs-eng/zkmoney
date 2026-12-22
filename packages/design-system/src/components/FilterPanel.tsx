import type { ReactNode } from "react"
import { TopNavIconButton } from "./NavBars"

export interface FilterPanelProps {
  title: string
  titleId?: string
  onBack?: () => void
  backLabel?: string
  action?: { label: string; onClick: () => void }
  children: ReactNode
  footer?: ReactNode
}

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
          <TopNavIconButton
            variant="sheet"
            icon="arrow-left"
            ariaLabel={backLabel}
            onClick={onBack}
          />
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
