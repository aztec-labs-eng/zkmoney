import type { ReactNode } from "react"
import { BackButton } from "./BackButton"
import { Icon } from "./Icon"

export interface PageHeaderProps {
  title: string
  currency?: string
  hideBalance?: { hidden: boolean; onToggle: () => void; label: string }
  trailing?: ReactNode
  back?: { label: string; onClick: () => void }
}

export function PageHeader({ title, currency, hideBalance, trailing, back }: PageHeaderProps) {
  return (
    <div className={back ? "zkm-page-header zkm-page-header--back" : "zkm-page-header"}>
      {back && <BackButton label={back.label} onClick={back.onClick} />}
      <h1 className="zkm-page-header__heading">
        <span className="zkm-page-header__title">{title}</span>
        {currency && <span className="zkm-page-header__currency">{currency}</span>}
      </h1>
      {hideBalance && (
        <button
          type="button"
          className="zkm-btn-reset zkm-hover zkm-page-header__toggle"
          aria-label={hideBalance.label}
          aria-pressed={hideBalance.hidden}
          onClick={hideBalance.onToggle}
        >
          <Icon name={hideBalance.hidden ? "eye-off" : "eye"} size={20} />
        </button>
      )}
      {trailing !== undefined && <div className="zkm-page-header__trailing">{trailing}</div>}
    </div>
  )
}
