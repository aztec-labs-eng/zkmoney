import { Icon } from "./Icon"

export interface ActiveFilter<T extends string> {
  value: T
  label: string
}

export interface ActiveFiltersProps<T extends string> {
  items: readonly ActiveFilter<T>[]
  onRemove: (value: T) => void
  /** Each chip's accessible name from its label, such as "Remove Savings". */
  removeLabel: (label: string) => string
  clearLabel: string
  onClear: () => void
  /** Names the row, such as "Applied filters". */
  ariaLabel: string
}

/** The filters applied to a list, each removable, then a "Clear all" text button. */
export function ActiveFilters<T extends string>({
  items,
  onRemove,
  removeLabel,
  clearLabel,
  onClear,
  ariaLabel,
}: ActiveFiltersProps<T>) {
  return (
    <div className="zkm-active-filters" role="group" aria-label={ariaLabel}>
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          className="zkm-btn-reset zkm-pressable zkm-hover zkm-active-filter"
          aria-label={removeLabel(item.label)}
          onClick={() => onRemove(item.value)}
        >
          {item.label}
          <Icon name="close-line" size={12} className="zkm-active-filter__icon" />
        </button>
      ))}
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable zkm-active-filters__clear"
        onClick={onClear}
      >
        {clearLabel}
      </button>
    </div>
  )
}
