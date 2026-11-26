import { Icon } from "./Icon"
import { TextField } from "./TextField"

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

/** A TextField holding an amount, with minus and plus buttons inside it, as the calculator's "Start with". */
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
  return (
    <TextField
      className="zkm-stepper"
      label={label}
      value={value}
      onChange={onChange}
      onBlur={onBlur}
      inputMode="decimal"
      trailing={
        <>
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
        </>
      }
    />
  )
}
