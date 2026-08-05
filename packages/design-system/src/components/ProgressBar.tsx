export type ProgressBarTone = "brand" | "green" | "amber"

export interface ProgressBarProps {
  /** 0..1. Ignored when `indeterminate`. */
  value?: number
  label?: string
  sublabel?: string
  tone?: ProgressBarTone
  indeterminate?: boolean
  className?: string
}

/** Horizontal progress track; `brand` fills with the purple-cyan gradient. */
export function ProgressBar({
  value = 0,
  label,
  sublabel,
  tone = "brand",
  indeterminate = false,
  className,
}: ProgressBarProps) {
  const clamped = Math.min(1, Math.max(0, value))
  return (
    <div className={["zkm-progress", className].filter(Boolean).join(" ")}>
      {(label || sublabel) && (
        <div className="zkm-progress__labels">
          {label && <span className="zkm-progress__label">{label}</span>}
          {sublabel && <span className="zkm-progress__sublabel">{sublabel}</span>}
        </div>
      )}
      <div
        className="zkm-progress__track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={indeterminate ? undefined : Math.round(clamped * 100)}
      >
        <div
          className={[
            "zkm-progress__fill",
            `zkm-progress__fill--${tone}`,
            indeterminate && "zkm-progress__fill--indeterminate",
          ]
            .filter(Boolean)
            .join(" ")}
          style={indeterminate ? undefined : { width: `${clamped * 100}%` }}
        />
      </div>
    </div>
  )
}
