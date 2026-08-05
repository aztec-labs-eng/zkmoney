import type { ReactNode } from "react"
import { Icon } from "./Icon"

export interface ChoiceCardOption {
  value: string
  title: string
  description?: string
  icon?: string
  /** Right-aligned metadata, e.g. "Tip: 0.35 BOLD" or "You pay gas". */
  meta?: ReactNode
  disabled?: boolean
}

export interface ChoiceCardGroupProps {
  options: ChoiceCardOption[]
  value: string | null
  onChange: (value: string) => void
  /** Side-by-side (2) for binary choices; stacked (1) default. */
  columns?: 1 | 2
  className?: string
}

/**
 * Radio group rendered as equal-weight cards, for choices where neither option
 * is the default (self-submit vs relayer, passkey vs import). Selection rings
 * the card in brand purple.
 */
export function ChoiceCardGroup({
  options,
  value,
  onChange,
  columns = 1,
  className,
}: ChoiceCardGroupProps) {
  return (
    <div
      role="radiogroup"
      className={["zkm-choice-group", columns === 2 && "zkm-choice-group--two-up", className]
        .filter(Boolean)
        .join(" ")}
    >
      {options.map((opt) => {
        const selected = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={opt.disabled}
            className={[
              "zkm-btn-reset zkm-choice-card",
              selected && "zkm-choice-card--selected",
              opt.disabled && "zkm-choice-card--disabled",
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={() => onChange(opt.value)}
          >
            <span className="zkm-choice-card__header">
              {opt.icon && <Icon name={opt.icon} size={16} />}
              <span className="zkm-choice-card__title">{opt.title}</span>
              {opt.meta && <span className="zkm-choice-card__meta">{opt.meta}</span>}
            </span>
            {opt.description && (
              <span className="zkm-choice-card__description">{opt.description}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}
