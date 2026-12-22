import type { ReactNode } from "react"
import { useEffect, useId, useRef, useState } from "react"
import { Icon, type IconName } from "./Icon"

export interface FactHint {
  label: string
  title: string
  rows: { label: string; value: string }[]
  note?: string
  above?: boolean
}

export interface Fact {
  label: string
  value: ReactNode
  hint?: FactHint
  note?: ReactNode
  breakdown?: { label: string; value: string }[]
}

export interface FactBoxProps {
  facts: Fact[]
  head?: ReactNode
  layout?: "split" | "columns"
  summary?: Fact[]
}

function FactHintButton({ hint }: { hint: FactHint }) {
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const unhover = useRef<ReturnType<typeof setTimeout>>(undefined)
  const tip = useId()
  const open = hovered || pinned

  useEffect(() => () => clearTimeout(unhover.current), [])

  useEffect(() => {
    if (!open) return
    const unpin = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setPinned(false)
    }
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      e.preventDefault()
      e.stopPropagation()
      setHovered(false)
      setPinned(false)
    }
    let focused = document.activeElement
    const closeOnFocusAway = (e: FocusEvent) => {
      if (e.target === focused) return
      focused = e.target as Element
      if (!root.current?.contains(focused) && !focused.contains(root.current)) {
        setHovered(false)
        setPinned(false)
      }
    }
    document.addEventListener("pointerdown", unpin)
    document.addEventListener("keydown", closeOnEscape, true)
    document.addEventListener("focusin", closeOnFocusAway)
    return () => {
      document.removeEventListener("pointerdown", unpin)
      document.removeEventListener("keydown", closeOnEscape, true)
      document.removeEventListener("focusin", closeOnFocusAway)
    }
  }, [open])

  return (
    <span
      ref={root}
      className="zkm-fact-hint"
      onPointerEnter={(e) => {
        if (e.pointerType !== "mouse") return
        clearTimeout(unhover.current)
        setHovered(true)
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== "mouse") return
        unhover.current = setTimeout(() => setHovered(false), 150)
      }}
    >
      <button
        type="button"
        className="zkm-btn-reset zkm-fact-hint__button"
        aria-label={hint.label}
        aria-expanded={open}
        aria-controls={tip}
        aria-describedby={tip}
        onClick={() => setPinned((p) => !p)}
      >
        <Icon name="information-line" size={12} />
      </button>
      <span
        id={tip}
        role="tooltip"
        className={`zkm-fact-hint__tip${hint.above ? " zkm-fact-hint__tip--above" : ""}`}
        hidden={!open}
      >
        <span className="zkm-fact-hint__title">{hint.title}</span>
        {hint.rows.map((row, i) => (
          <span key={i} className="zkm-fact-hint__row">
            <span className="zkm-fact-hint__row-label">{row.label}</span>
            <span>{row.value}</span>
          </span>
        ))}
        {hint.note && <span>{hint.note}</span>}
      </span>
    </span>
  )
}

function BreakdownFact({
  fact,
}: {
  fact: Fact & { breakdown: { label: string; value: string }[] }
}) {
  const [open, setOpen] = useState(true)
  return (
    <div className="zkm-fact-box__row zkm-fact-box__row--breakdown">
      <dt className="zkm-fact-box__label">{fact.label}</dt>
      <dd className="zkm-fact-box__value">
        <button
          type="button"
          className="zkm-btn-reset zkm-fact-box__toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {fact.value}
          <Icon
            name="chevron-down"
            size={16}
            className={
              open
                ? "zkm-protection__chevron zkm-protection__chevron--open"
                : "zkm-protection__chevron"
            }
          />
        </button>
      </dd>
      {open && (
        <dd className="zkm-fact-box__breakdown">
          {fact.breakdown.map((row, i) => (
            <span key={i} className="zkm-fact-box__part">
              <span>{row.label}</span>
              <span className="zkm-fact-box__part-value">{row.value}</span>
            </span>
          ))}
        </dd>
      )}
    </div>
  )
}

export function FactBox({ facts, head, layout = "split", summary }: FactBoxProps) {
  const columns = layout === "columns" ? " zkm-fact-box--columns" : ""
  const rowsOf = (list: Fact[]) =>
    list.map((fact, i) =>
      fact.breakdown ? (
        <BreakdownFact key={i} fact={{ ...fact, breakdown: fact.breakdown }} />
      ) : (
        <div
          key={i}
          className={
            fact.note === undefined
              ? "zkm-fact-box__row"
              : "zkm-fact-box__row zkm-fact-box__row--noted"
          }
        >
          <dt className="zkm-fact-box__label">
            {fact.label}
            {fact.hint && <FactHintButton hint={fact.hint} />}
          </dt>
          <dd className="zkm-fact-box__value">{fact.value}</dd>
          {fact.note !== undefined && <dd className="zkm-fact-box__note">{fact.note}</dd>}
        </div>
      ),
    )
  const rows = rowsOf(facts)
  if (head === undefined && summary === undefined)
    return <dl className={`zkm-sheet-card zkm-fact-box${columns}`}>{rows}</dl>
  return (
    <div className="zkm-sheet-card zkm-fact-box">
      {head !== undefined && (
        <>
          {head}
          <hr className="zkm-fact-box__divider" />
        </>
      )}
      <dl className={`zkm-fact-box__list${columns}`}>{rows}</dl>
      {summary !== undefined && summary.length > 0 && (
        <>
          <hr className="zkm-fact-box__divider" />
          <dl className={`zkm-fact-box__list${columns}`}>{rowsOf(summary)}</dl>
        </>
      )}
    </div>
  )
}

export interface InfoBoxProps {
  title?: string
  children: ReactNode
  tone?: "note" | "alert" | "success"
  icon?: IconName
  action?: { title: string; onClick: () => void; disabled?: boolean }
  role?: "note" | "status"
  testId?: string
}

export function InfoBox({
  title,
  children,
  tone = "note",
  icon,
  action,
  role = "note",
  testId,
}: InfoBoxProps) {
  const toneClass = tone === "note" ? "" : ` zkm-info-box--${tone}`
  return (
    <div
      className={`zkm-info-box${toneClass}${action ? " zkm-info-box--action" : ""}`}
      role={role}
      data-testid={testId}
    >
      <Icon
        name={
          icon ??
          (tone === "alert"
            ? "alert-fill"
            : tone === "success"
            ? "check-circle"
            : "information-line")
        }
        size={16}
        className="zkm-info-box__icon"
      />
      <div className="zkm-info-box__text">
        {title && <div className="zkm-info-box__title">{title}</div>}
        <div className="zkm-info-box__body">{children}</div>
      </div>
      {action && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-activity-action zkm-activity-action--neutral zkm-info-box__action"
          disabled={action.disabled}
          onClick={action.onClick}
        >
          {action.title}
        </button>
      )}
    </div>
  )
}

export interface ChoiceCardProps {
  name: string
  value: string
  checked: boolean
  onChange: (value: string) => void
  label: string
  description?: string
  badge?: string
  disabled?: boolean
  children?: ReactNode
}

export function ChoiceCard({
  name,
  value,
  checked,
  onChange,
  label,
  description,
  badge,
  disabled,
  children,
}: ChoiceCardProps) {
  return (
    <div
      className={[
        "zkm-choice-card",
        checked && "zkm-choice-card--checked",
        disabled && "zkm-choice-card--disabled",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <label className="zkm-choice-card__choice">
        <input
          type="radio"
          className="zkm-choice-card__input"
          name={name}
          value={value}
          checked={checked}
          disabled={disabled}
          onChange={() => onChange(value)}
        />
        <span
          className={["zkm-choice-card__radio zkm-radio", checked && "zkm-radio--on"]
            .filter(Boolean)
            .join(" ")}
          aria-hidden
        />
        <span className="zkm-choice-card__text">
          <span className="zkm-choice-card__title-row">
            <span className="zkm-choice-card__label">{label}</span>
            {badge && <span className="zkm-choice-card__badge">{badge}</span>}
          </span>
          {description && <span className="zkm-choice-card__description">{description}</span>}
        </span>
      </label>
      {children && <div className="zkm-choice-card__help">{children}</div>}
    </div>
  )
}
