import type { ReactNode } from "react"

export interface PickRowProps {
  name: string
  value?: ReactNode
  leading?: ReactNode
  detail?: string
  checked?: boolean
  onPick?: () => void
  action?: ReactNode
  disabled?: boolean
}

export function PickRow({
  name,
  value,
  leading,
  detail,
  checked = false,
  onPick,
  action,
  disabled,
}: PickRowProps) {
  const body = (
    <>
      <span className="zkm-pick-row__avatar" aria-hidden>
        {leading ?? name.trim().charAt(0).toUpperCase()}
      </span>
      <span className="zkm-pick-row__who">
        <span className="zkm-pick-row__name">{name}</span>
        {detail && <span className="zkm-pick-row__detail">{detail}</span>}
      </span>
      {value !== undefined && <span className="zkm-pick-row__value">{value}</span>}
    </>
  )
  if (action)
    return (
      <div className="zkm-pick-row">
        {body}
        <span className="zkm-pick-row__action">{action}</span>
      </div>
    )
  if (!onPick) return <div className="zkm-pick-row zkm-pick-row--done">{body}</div>
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      className={`zkm-btn-reset zkm-pick-row${checked ? " zkm-pick-row--checked" : ""}`}
      disabled={disabled}
      onClick={onPick}
    >
      {body}
      <span
        className={`zkm-pick-row__radio zkm-radio${checked ? " zkm-radio--on" : ""}`}
        aria-hidden
      />
    </button>
  )
}
