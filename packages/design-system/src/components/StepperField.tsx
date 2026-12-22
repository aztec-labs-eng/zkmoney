import { Icon } from "./Icon"
import { TextField } from "./TextField"

export interface StepperFieldProps {
  label: string
  value: string
  onChange: (text: string) => void
  onBlur?: () => void
  onDecrement: () => void
  onIncrement: () => void
  decrementLabel: string
  incrementLabel: string
  atMinimum?: boolean
}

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
  label?: string
  onClick?: () => void
  disabled?: boolean
  size?: "sm" | "md"
}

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
