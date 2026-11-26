import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface PageHeaderProps {
  title: string
  /** Beside the title in the secondary color, such as "USD". */
  currency?: string
  /** An eye button that hides and shows the page's amounts. */
  hideBalance?: { hidden: boolean; onToggle: () => void; label: string }
  /** At the far end of the row. */
  trailing?: ReactNode
}

/** A shell page's title row, as "Portfolio USD 👁". */
export function PageHeader({ title, currency, hideBalance, trailing }: PageHeaderProps) {
  return (
    <div className="zkm-page-header">
      <h1 className="zkm-page-header__heading">
        <span className="zkm-page-header__title">{title}</span>
        {currency && <span className="zkm-page-header__currency">{currency}</span>}
      </h1>
      {hideBalance && (
        <button
          type="button"
          className="zkm-btn-reset zkm-page-header__toggle"
          aria-label={hideBalance.label}
          aria-pressed={hideBalance.hidden}
          onClick={hideBalance.onToggle}
        >
          <Icon name={hideBalance.hidden ? "eye-off" : "eye-line"} size={20} />
        </button>
      )}
      {trailing !== undefined && <div className="zkm-page-header__trailing">{trailing}</div>}
    </div>
  )
}
