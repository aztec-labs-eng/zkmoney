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
          <StepButton
            icon="minus"
            label={decrementLabel}
            disabled={atMinimum}
            onClick={onDecrement}
          />
          <StepButton icon="plus" label={incrementLabel} onClick={onIncrement} />
        </>
      }
    />
  )
}

export interface StepButtonProps {
  icon: "minus" | "plus"
  /** The button's accessible name, as "More people". Unset, the circle only shows the glyph. */
  label?: string
  onClick?: () => void
  disabled?: boolean
  /** "sm" is the 32px circle of a form's list, as Split a bill's. Default "md", the calculator's 40px. */
  size?: "sm" | "md"
}

/**
 * A stepper's round minus or plus, as the calculator's and Split a bill's count. With no `onClick`
 * it is the same circle drawn for a row it leads, as "Add a name or @tag".
 */
export function StepButton({
  icon,
  label,
  onClick,
  disabled = false,
  size = "md",
}: StepButtonProps) {
  const glyph = size === "sm" ? 14 : 16
  const mark = <Icon name={icon} size={glyph} />
  const className = `zkm-stepper__step${size === "sm" ? " zkm-stepper__step--sm" : ""}`
  if (!onClick)
    return (
      <span className={className} aria-hidden>
        {mark}
      </span>
    )
  return (
    <button
      type="button"
      className={`zkm-btn-reset zkm-pressable ${className}`}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {mark}
    </button>
  )
}
