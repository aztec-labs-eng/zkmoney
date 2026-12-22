import { useId } from "react"
import { Icon, type IconName } from "./Icon"
import { TextLink } from "./TextLink"

export interface ChecklistRowProps {
  done: boolean
  label: string
  detail?: string
  muted?: boolean
  action?: { label: string; onClick: () => void }
}

export function ChecklistRow({ done, label, detail, muted, action }: ChecklistRowProps) {
  const labelId = useId()
  return (
    <div
      className={["zkm-checklist-row", muted && "zkm-checklist-row--muted"]
        .filter(Boolean)
        .join(" ")}
    >
      {done ? (
        <Icon name="check-circle-fill" size={22} color="var(--accent-green)" />
      ) : (
        <Icon name="alert-fill" size={22} color="var(--accent-warning)" />
      )}
      <span className="zkm-checklist-row__text">
        <span id={labelId} className="zkm-checklist-row__label">
          {label}
        </span>
        {detail && <span className="zkm-checklist-row__detail">{detail}</span>}
      </span>
      {action && (
        <TextLink size={13} ariaDescribedBy={labelId} onClick={action.onClick}>
          {action.label}
        </TextLink>
      )}
    </div>
  )
}

export interface KeyStatusRowProps {
  name: string
  detail?: string
  status?: "added" | "missing" | "empty"
  icon?: IconName
  action?: { label: string; onClick: () => void; disabled?: boolean; testId?: string }
}

export function KeyStatusRow({
  name,
  detail,
  status,
  icon = "passkey",
  action,
}: KeyStatusRowProps) {
  return (
    <div className="zkm-key-status-row">
      {status === "empty" && action ? (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-key-status-row__icon zkm-key-status-row__icon--empty"
          disabled={action.disabled}
          onClick={action.onClick}
          tabIndex={-1}
          aria-hidden
        >
          <Icon name="plus" size={14} color="var(--accent-violet)" />
        </button>
      ) : status === "empty" ? (
        <span className="zkm-key-status-row__icon zkm-key-status-row__icon--empty">
          <Icon name="plus" size={14} color="var(--accent-violet)" />
        </span>
      ) : (
        <span className="zkm-key-status-row__icon">
          <Icon name={icon} size={18} color="var(--ink)" />
        </span>
      )}
      <span className="zkm-key-status-row__text">
        <span className="zkm-key-status-row__name">{name}</span>
        {detail && <span className="zkm-key-status-row__detail">{detail}</span>}
      </span>
      {status === "added" && (
        <span className="zkm-key-status-row__added">
          <Icon name="check-micro" size={12} />
        </span>
      )}
      {status === "missing" && <Icon name="alert-fill" size={20} color="var(--accent-warning)" />}
      {action && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-key-status-row__action"
          disabled={action.disabled}
          onClick={action.onClick}
          data-testid={action.testId}
        >
          {action.label}
        </button>
      )}
    </div>
  )
}
