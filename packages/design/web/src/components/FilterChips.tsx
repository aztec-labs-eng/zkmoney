import { Icon } from "./Icon"

export interface FilterChipOption<T extends string> {
  value: T
  label: string
  /** After the label, such as "edit-line" on a chosen custom date range. */
  trailingIcon?: string
}

interface FilterChipsBase<T extends string> {
  options: readonly FilterChipOption<T>[]
  /** Names the row. Omit it inside a `FilterSection`, whose label names the group. */
  ariaLabel?: string
  /** "fill" is the row over a list; "outline" the outlined chips of a filter panel. Default "fill". */
  variant?: "fill" | "outline"
}

/** One chip selected at a time. */
export interface FilterChipsSingleProps<T extends string> extends FilterChipsBase<T> {
  value: T
  onChange: (value: T) => void
  allowDeselect?: false
  values?: never
  onToggle?: never
}

/** At most one chip selected; pressing the selected chip clears it. */
export interface FilterChipsDeselectProps<T extends string> extends FilterChipsBase<T> {
  value: T | undefined
  onChange: (value: T | undefined) => void
  allowDeselect: true
  values?: never
  onToggle?: never
}

/** Any number of chips selected, each pressed on and off. */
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

/** A row of capsules that filter a list, each a toggle button. */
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
