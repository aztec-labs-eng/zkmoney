import { useId } from "react"
import { Icon } from "./Icon"

export interface StepperFieldProps {
  label: string
  /** The figure as it reads, as "$1,000". */
  value: string
  /** What was typed; the caller parses and formats it. */
  onChange: (text: string) => void
  onBlur?: () => void
  onDecrement: () => void
  onIncrement: () => void
  /** Names the minus button, as "Less". */
  decrementLabel: string
  /** Names the plus button, as "More". */
  incrementLabel: string
  /** Disables the minus button, as at zero. */
  atMinimum?: boolean
}

/** A labeled amount with minus and plus buttons beside it, as the calculator's "Start with". */
export function StepperField({
  label,
  value,
  onChange,
  onBlur,
  onDecrement,
  onIncrement,
  decrementLabel,
  incrementLabel,
  atMinimum = false,
}: StepperFieldProps) {
  const id = useId()
  return (
    <div className="zkm-stepper">
      <label className="zkm-stepper__label" htmlFor={id}>
        {label}
      </label>
      <span className="zkm-stepper__field">
        <input
          id={id}
          className="zkm-stepper__input"
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
        />
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-stepper__step"
          aria-label={decrementLabel}
          disabled={atMinimum}
          onClick={onDecrement}
        >
          <Icon name="minus" size={20} />
        </button>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-stepper__step"
          aria-label={incrementLabel}
          onClick={onIncrement}
        >
          <Icon name="plus" size={20} />
        </button>
      </span>
    </div>
  )
}
