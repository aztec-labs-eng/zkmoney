import { Icon } from "./Icon"

export interface FilterChipOption<T extends string> {
  value: T
  label: string
  trailingIcon?: string
}

interface FilterChipsBase<T extends string> {
  options: readonly FilterChipOption<T>[]
  ariaLabel?: string
  variant?: "fill" | "outline"
}

export interface FilterChipsSingleProps<T extends string> extends FilterChipsBase<T> {
  value: T
  onChange: (value: T) => void
  allowDeselect?: false
  values?: never
  onToggle?: never
}

export interface FilterChipsDeselectProps<T extends string> extends FilterChipsBase<T> {
  value: T | undefined
  onChange: (value: T | undefined) => void
  allowDeselect: true
  values?: never
  onToggle?: never
}

export interface FilterChipsMultiProps<T extends string> extends FilterChipsBase<T> {
  values: readonly T[]
  onToggle: (value: T) => void
  value?: never
  onChange?: never
  allowDeselect?: never
}

export type FilterChipsProps<T extends string> =
  | FilterChipsSingleProps<T>
  | FilterChipsDeselectProps<T>
  | FilterChipsMultiProps<T>

export function FilterChips<T extends string>(props: FilterChipsProps<T>) {
  const { options, ariaLabel, variant = "fill" } = props
  const pressed = (value: T) =>
    props.values !== undefined ? props.values.includes(value) : props.value === value
  const press = (value: T) => {
    if (props.values !== undefined) props.onToggle(value)
    else if (props.allowDeselect) props.onChange(pressed(value) ? undefined : value)
    else props.onChange(value)
  }
  return (
    <div
      className={`zkm-filter-chips${variant === "outline" ? " zkm-filter-chips--outline" : ""}`}
      role={ariaLabel ? "group" : undefined}
      aria-label={ariaLabel}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={pressed(option.value)}
          className="zkm-btn-reset zkm-pressable zkm-hover zkm-filter-chip"
          onClick={() => press(option.value)}
        >
          {option.label}
          {option.trailingIcon && (
            <Icon name={option.trailingIcon} size={13} className="zkm-filter-chip__icon" />
          )}
        </button>
      ))}
    </div>
  )
}
