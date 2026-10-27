import {
  REPEAT_CHOICES,
  dayInputValue,
  parsePaymentCount,
  startAtFor,
  type RepeatChoice,
} from "./recurringRequestFlow"

/** The contact request form's fields. `count` blank means "until I stop it". */
export interface RequestDraft {
  amount: string
  note: string
  repeat: RepeatChoice
  start: string
  count: string
}

export function emptyRequestDraft(): RequestDraft {
  return { amount: "", note: "", repeat: "once", start: dayInputValue(), count: "" }
}

/** Why a repeating draft cannot be sent, or undefined. */
export function recurringScheduleError(draft: RequestDraft): string | undefined {
  if (draft.repeat === "once") return undefined
  if (startAtFor(draft.start) === null) return "Choose today or a later day to start."
  if (parsePaymentCount(draft.count) === null)
    return "Enter a whole number of payments, or leave it blank."
  return undefined
}

const fieldStyle = {
  background: "transparent",
  border: "none",
  outline: "none",
  color: "inherit",
  font: "inherit",
  fontSize: 15,
} as const

/** Once or a repeat; a repeat also takes the first day and an optional number of payments. */
export function RepeatFields({
  draft,
  onChange,
}: {
  draft: RequestDraft
  onChange: (draft: RequestDraft) => void
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div className="ww-chip-row" role="radiogroup" aria-label="Repeats">
        {REPEAT_CHOICES.map((choice) => (
          <button
            key={choice.value}
            type="button"
            role="radio"
            aria-checked={draft.repeat === choice.value}
            className="zkm-btn-reset zkm-pressable ww-activity__chip"
            data-active={draft.repeat === choice.value || undefined}
            onClick={() => onChange({ ...draft, repeat: choice.value })}
          >
            {choice.label}
          </button>
        ))}
      </div>
      {draft.repeat !== "once" && (
        <div className="zkm-two-party-card ww-request-card" style={{ display: "flex", gap: 12 }}>
          <label
            style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2, fontSize: 13 }}
          >
            First payment
            <input
              type="date"
              min={dayInputValue()}
              value={draft.start}
              onChange={(e) => onChange({ ...draft, start: e.target.value })}
              style={fieldStyle}
            />
          </label>
          <label
            style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2, fontSize: 13 }}
          >
            Payments
            <input
              inputMode="numeric"
              placeholder="Until I stop"
              value={draft.count}
              onChange={(e) => onChange({ ...draft, count: e.target.value.replace(/\D/g, "") })}
              style={fieldStyle}
            />
          </label>
        </div>
      )}
      {draft.repeat !== "once" && (
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          They confirm each payment. Nothing is taken from their balance automatically.
        </span>
      )}
    </div>
  )
}
