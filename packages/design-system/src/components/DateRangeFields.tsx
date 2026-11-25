export type DateRangeEnd = "from" | "to"

export interface DateRangeFieldsProps {
  fromLabel: string
  toLabel: string
  /** The start, already formatted; empty for none yet. */
  fromText: string
  /** The end, already formatted; empty for none yet. */
  toText: string
  /** The end the next pick sets, outlined more strongly. */
  active: DateRangeEnd
  /** Makes each box a toggle button that activates its end. */
  onActivate?: (end: DateRangeEnd) => void
}

/** The From and To boxes above a calendar, side by side. */
export function DateRangeFields({
  fromLabel,
  toLabel,
  fromText,
  toText,
  active,
  onActivate,
}: DateRangeFieldsProps) {
  const fields = [
    { end: "from", label: fromLabel, text: fromText },
    { end: "to", label: toLabel, text: toText },
  ] as const
  return (
    <div className="zkm-date-range-fields">
      {fields.map(({ end, label, text }) => {
        const className = `zkm-date-range-field${
          end === active ? " zkm-date-range-field--active" : ""
        }`
        const content = (
          <>
            <span className="zkm-date-range-field__label">{label}</span>
            <span className="zkm-date-range-field__value">{text}</span>
          </>
        )
        if (!onActivate)
          return (
            <div key={end} className={className} aria-current={end === active || undefined}>
              {content}
            </div>
          )
        return (
          <button
            key={end}
            type="button"
            className={`zkm-btn-reset zkm-pressable ${className}`}
            aria-pressed={end === active}
            onClick={() => onActivate(end)}
          >
            {content}
          </button>
        )
      })}
    </div>
  )
}
