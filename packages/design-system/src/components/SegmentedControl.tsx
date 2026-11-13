import { Icon } from "./Icon"

export interface SegmentedControlOption<T extends string> {
  value: T
  label: string
  /** Before the label, such as "sun-line". */
  icon?: string
  /** In place of `icon` while the segment is selected, such as a filled glyph. */
  selectedIcon?: string
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedControlOption<T>[]
  value: T
  onChange: (value: T) => void
  ariaLabel: string
  /** "brand" is the larger control a setting uses, as Light and Dark: the selected segment takes the brand gradient. */
  variant?: "default" | "brand"
}

/** A small capsule of two or three segments that switches the list under it, as Received and Sent. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  variant = "default",
}: SegmentedControlProps<T>) {
  return (
    <div
      className={variant === "brand" ? "zkm-segmented zkm-segmented--brand" : "zkm-segmented"}
      role="tablist"
      aria-label={ariaLabel}
    >
      {options.map((option) => {
        const selected = option.value === value
        const icon = selected ? option.selectedIcon ?? option.icon : option.icon
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={selected}
            className="zkm-btn-reset zkm-segmented__segment"
            onClick={() => onChange(option.value)}
          >
            {icon && <Icon name={icon} size={14} />}
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
