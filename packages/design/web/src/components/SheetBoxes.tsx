import type { ReactNode } from "react"
import { useEffect, useId, useRef, useState } from "react"
import { Icon, type IconName } from "./Icon"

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
  /** Beside the label in place of a hint, such as a flow's own info button. */
  info?: ReactNode
  /** A line under the fact, across the box, as what a fee includes. */
  note?: ReactNode
  /** What the value is made of, in a box under the row that its chevron folds; open at first. */
  breakdown?: { label: string; value: string }[]
}

export interface FactBoxProps {
  facts: Fact[]
  /** Above the facts, past a divider, such as the `HoldingRow` they describe. */
  head?: ReactNode
  /** `columns` sets each value beside its label, for facts that read as sentences. */
  layout?: "split" | "columns"
  /** Facts under the others, past a divider, such as the total a move costs. */
  summary?: Fact[]
}

/**
 * Opens on mouse hover, and stays open after a tap, click or Enter until a press or focus lands
 * elsewhere.
 */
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
        // Stays mounted while closed, so screen readers read it as the button's description.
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

/** Label and value lines in a bordered box: cost, time, what was charged. */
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
            {fact.info}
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
  /** Omit for a note that is one paragraph, as the explainer over a list. */
  title?: string
  children: ReactNode
  /** note = something to know; alert = something went wrong and needs another try; success = a
   *  check that passed, such as a pasted address. */
  tone?: "note" | "alert" | "success"
  /** Replaces the tone's icon, as a clock for something still to happen. */
  icon?: IconName
  /** A small button at the end of the box, for the one thing the note lets you do. */
  action?: { title: string; onClick: () => void; disabled?: boolean }
  /** "status" for a note that appears in answer to something, so a screen reader says it. */
  role?: "note" | "status"
  testId?: string
}

/** A boxed note under a sheet's lead: indigo, pink when something went wrong, or green
 *  for a check that passed. */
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
  /** Radio group name; cards sharing it form one choice. */
  name: string
  value: string
  checked: boolean
  onChange: (value: string) => void
  label: string
  description?: string
  /** Pill after the label, e.g. "Recommended". */
  badge?: string
  disabled?: boolean
  /** Help under the description, e.g. a `TextLink`; its controls don't pick the card. */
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
      {/* The help can't sit inside the label: a label may hold no button. */}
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
