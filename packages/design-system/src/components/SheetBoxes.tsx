import type { ReactNode } from "react"
import { useEffect, useId, useRef, useState } from "react"
import { Icon } from "./Icon"

export interface FactHint {
  /** Accessible name of the info button. */
  label: string
  title: string
  rows: { label: string; value: string }[]
  note?: string
  /** Opens above the label, for a fact whose rows below must stay readable. */
  above?: boolean
}

export interface Fact {
  label: string
  value: ReactNode
  /** Breakdown behind an info icon beside the label. */
  hint?: FactHint
  /** What the value is made of, in a box under the row that its chevron folds; open at first. */
  breakdown?: { label: string; value: string }[]
}

export interface FactBoxProps {
  facts: Fact[]
  /** Above the facts, past a divider, such as the `HoldingRow` they describe. */
  head?: ReactNode
  /** `columns` sets each value beside its label, for facts that read as sentences. */
  layout?: "split" | "columns"
}

export interface HelpHintProps {
  /** Accessible name of the icon button. */
  label: string
  title: string
  /** The tip's lines under its title. */
  children?: ReactNode
  /** Opens above the icon, for a hint whose content below must stay readable. */
  above?: boolean
  icon?: "information-line" | "question-circle"
  testId?: string
}

/**
 * An icon button whose tip explains what it sits beside. Opens on mouse hover, and stays open after
 * a tap, click or Enter until a press or focus lands elsewhere.
 */
export function HelpHint({
  label,
  title,
  children,
  above,
  icon = "information-line",
  testId,
}: HelpHintProps) {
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
    // Captured, so wherever focus is, Escape closes only the tip and never the dialog around it.
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      e.preventDefault()
      e.stopPropagation()
      setHovered(false)
      setPinned(false)
    }
    // Focus landing outside the hint closes it, even under a resting mouse, so the tip never
    // covers what has focus. A press on the tip can move focus to the dialog card around it, so
    // the card doesn't count; presses outside are the pointerdown listener's.
    let focused = document.activeElement
    const closeOnFocusAway = (e: FocusEvent) => {
      // Coming back to the window fires focusin again on the element that already had focus.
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
      data-testid={testId}
      onPointerEnter={(e) => {
        if (e.pointerType !== "mouse") return
        clearTimeout(unhover.current)
        setHovered(true)
      }}
      // A short grace, so the pointer can cross the gap to the tip on any path.
      onPointerLeave={(e) => {
        if (e.pointerType !== "mouse") return
        unhover.current = setTimeout(() => setHovered(false), 150)
      }}
    >
      <button
        type="button"
        className="zkm-btn-reset zkm-fact-hint__button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={tip}
        aria-describedby={tip}
        onClick={() => setPinned((p) => !p)}
      >
        <Icon name={icon} size={12} />
      </button>
      <span
        id={tip}
        role="tooltip"
        className={`zkm-fact-hint__tip${above ? " zkm-fact-hint__tip--above" : ""}`}
        // Stays mounted while closed, so screen readers read it as the button's description.
        hidden={!open}
      >
        <span className="zkm-fact-hint__title">{title}</span>
        {children}
      </span>
    </span>
  )
}

/** A fact's breakdown, behind the info icon beside its label. */
function FactHintButton({ hint }: { hint: FactHint }) {
  return (
    <HelpHint label={hint.label} title={hint.title} {...(hint.above && { above: true })}>
      {hint.rows.map((row, i) => (
        <span key={i} className="zkm-fact-hint__row">
          <span className="zkm-fact-hint__row-label">{row.label}</span>
          <span>{row.value}</span>
        </span>
      ))}
      {hint.note && <span>{hint.note}</span>}
    </HelpHint>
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

/** Label and value lines in a bordered box: cost, time, what was charged. */
export function FactBox({ facts, head, layout = "split" }: FactBoxProps) {
  const columns = layout === "columns" ? " zkm-fact-box--columns" : ""
  const rows = facts.map((fact, i) =>
    fact.breakdown ? (
      <BreakdownFact key={i} fact={{ ...fact, breakdown: fact.breakdown }} />
    ) : (
      <div key={i} className="zkm-fact-box__row">
        <dt className="zkm-fact-box__label">
          {fact.label}
          {fact.hint && <FactHintButton hint={fact.hint} />}
        </dt>
        <dd className="zkm-fact-box__value">{fact.value}</dd>
      </div>
    ),
  )
  if (head === undefined) return <dl className={`zkm-sheet-card zkm-fact-box${columns}`}>{rows}</dl>
  return (
    <div className="zkm-sheet-card zkm-fact-box">
      {head}
      <hr className="zkm-fact-box__divider" />
      <dl className={`zkm-fact-box__list${columns}`}>{rows}</dl>
    </div>
  )
}

export interface InfoBoxProps {
  title?: string
  children: ReactNode
}

/** Calm blue-gray note: something to know, not something wrong. */
export function InfoBox({ title, children }: InfoBoxProps) {
  return (
    <div className="zkm-info-box" role="note">
      <Icon name="information-fill" size={16} className="zkm-info-box__icon" />
      <div className="zkm-info-box__text">
        {title && <div className="zkm-info-box__title">{title}</div>}
        <div className="zkm-info-box__body">{children}</div>
      </div>
    </div>
  )
}

export interface ChoiceCardProps {
  /** Radio group name; cards sharing it form one choice. */
  name: string
  value: string
  checked: boolean
  onChange: (value: string) => void
  label: string
  description?: string
  /** Pill after the label, e.g. "Recommended". */
  badge?: string
  /** Help beside the label, e.g. a `HelpHint`; its controls don't pick the card. */
  hint?: ReactNode
  disabled?: boolean
  /** Help under the description, e.g. a `SheetLink`; its controls don't pick the card. */
  children?: ReactNode
}

/** One option of a single choice, as a card with a radio. */
export function ChoiceCard({
  name,
  value,
  checked,
  onChange,
  label,
  description,
  badge,
  hint,
  disabled,
  children,
}: ChoiceCardProps) {
  const id = useId()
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
      {/* The words and the help sit beside the label, which may hold no button; they name the radio. */}
      <div className="zkm-choice-card__row">
        <label className="zkm-choice-card__choice">
          <input
            type="radio"
            className="zkm-choice-card__input"
            name={name}
            value={value}
            checked={checked}
            disabled={disabled}
            onChange={() => onChange(value)}
            aria-labelledby={badge ? `${id}-label ${id}-badge` : `${id}-label`}
            {...(description && { "aria-describedby": `${id}-description` })}
          />
          <span className="zkm-choice-card__radio" aria-hidden />
        </label>
        <span className="zkm-choice-card__text">
          <span className="zkm-choice-card__title-row">
            <span id={`${id}-label`} className="zkm-choice-card__label">
              {label}
            </span>
            {badge && (
              <span id={`${id}-badge`} className="zkm-choice-card__badge">
                {badge}
              </span>
            )}
            {hint}
          </span>
          {description && (
            <span id={`${id}-description`} className="zkm-choice-card__description">
              {description}
            </span>
          )}
        </span>
      </div>
      {children && <div className="zkm-choice-card__help">{children}</div>}
    </div>
  )
}
