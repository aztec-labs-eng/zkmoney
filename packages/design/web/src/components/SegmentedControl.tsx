import type { CSSProperties, KeyboardEvent } from "react"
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
  /**
   * "brand" is the larger control a setting uses, as Light and Dark: the selected segment takes the
   * brand gradient. "pills" is a centered row of round periods, only the chosen one filled, as a
   * chart's 1H to 1Y.
   */
  variant?: "default" | "brand" | "pills"
  /** Spans its container, each segment an equal share, as New request's "Who from?". */
  fill?: boolean
}

/** A small capsule of two or three segments that switches the list under it, as Received and Sent. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  variant = "default",
  fill = false,
}: SegmentedControlProps<T>) {
  const slides = fill && variant !== "pills"
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = options.findIndex((option) => option.value === value)
    const last = options.length - 1
    const next = {
      ArrowRight: current === last ? 0 : current + 1,
      ArrowLeft: current <= 0 ? last : current - 1,
      Home: 0,
      End: last,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    onChange(options[next].value)
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }
  return (
    <div
      className={[
        "zkm-segmented",
        variant !== "default" && `zkm-segmented--${variant}`,
        fill && "zkm-segmented--fill",
      ]
        .filter(Boolean)
        .join(" ")}
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      style={
        slides
          ? ({
              "--zkm-segmented-count": options.length,
              "--zkm-segmented-index": Math.max(
                0,
                options.findIndex((option) => option.value === value),
              ),
            } as CSSProperties)
          : undefined
      }
    >
      {slides && <span className="zkm-segmented__thumb" aria-hidden />}
      {options.map((option) => {
        const selected = option.value === value
        const icon = selected ? option.selectedIcon ?? option.icon : option.icon
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={`zkm-btn-reset zkm-segmented__segment${
              variant === "pills" ? " zkm-hover" : ""
            }`}
            onClick={() => onChange(option.value)}
          >
            {icon && <Icon name={icon} size={14} />}
            {variant === "pills" ? (
              <span className="zkm-segmented__label" data-label={option.label}>
                {option.label}
              </span>
            ) : (
              option.label
            )}
          </button>
        )
      })}
    </div>
  )
}
