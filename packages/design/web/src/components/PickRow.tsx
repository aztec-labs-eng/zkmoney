import type { ReactNode } from "react"

export interface PickRowProps {
  /** Who the row is for: its title, and the initial in its avatar. */
  name: string
  /** What sits at the end: an amount, or for a done row its status, as "Paid". */
  value?: ReactNode
  /** In place of the initial avatar, as the link icon of a place anyone can take. */
  leading?: ReactNode
  /** A line under the name, as a zk.money name under the name someone goes by. */
  detail?: string
  checked?: boolean
  /** Picks the row. Unset, the row is done: dimmed, no radio, nothing to press. */
  onPick?: () => void
  /** A button at the end in place of the radio, as Pay; the row itself is then not pressed. */
  action?: ReactNode
  disabled?: boolean
}

/**
 * One row of a list to pick one from, as the names on a split: an initial avatar, the name, the
 * value at the end and a radio after it. The picked row takes the indigo edge and avatar. A row with
 * no `onPick` is done, as a share already paid. A row with an `action` offers that button instead.
 */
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
