export interface FilterChipOption<T extends string> {
  value: T
  label: string
}

export interface FilterChipsProps<T extends string> {
  options: readonly FilterChipOption<T>[]
  value: T
  onChange: (value: T) => void
  ariaLabel: string
}

/** A row of capsules that filter the list under it, one selected at a time. */
export function FilterChips<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: FilterChipsProps<T>) {
  return (
    <div className="zkm-filter-chips" role="group" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          className="zkm-btn-reset zkm-pressable zkm-filter-chip"
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
