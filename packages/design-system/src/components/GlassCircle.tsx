import type { CSSProperties, ReactNode } from "react"
import { Icon } from "./Icon"

export interface GlassCircleButtonProps {
  onClick?: () => void
  size?: number
  children: ReactNode
  ariaLabel?: string
  className?: string
  style?: CSSProperties
  disabled?: boolean
  testId?: string
}

export function GlassCircleButton({
  onClick,
  size = 40,
  children,
  ariaLabel,
  className,
  style,
  disabled,
  testId,
}: GlassCircleButtonProps) {
  const cls = ["zkm-glass-circle zkm-glass-circle--faint", className].filter(Boolean).join(" ")
  const dim = { width: size, height: size, ...style }
  if (!onClick) {
    return (
      <div className={cls} style={dim}>
        {children}
      </div>
    )
  }
  return (
    <button
      type="button"
      className={`zkm-btn-reset ${cls}`}
      style={dim}
      onClick={onClick}
      aria-label={ariaLabel}
      disabled={disabled}
      data-testid={testId}
    >
      {children}
    </button>
  )
}

export interface IconCircleProps {
  name: string
  size?: number
  glyphSize?: number
  square?: boolean
  className?: string
}

export function IconCircle({
  name,
  size = 40,
  glyphSize = 18,
  square = false,
  className,
}: IconCircleProps) {
  return (
    <div
      className={[
        "zkm-glass-circle zkm-glass-circle--bright",
        square && "zkm-glass-circle--square",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ width: size, height: size }}
    >
      <Icon name={name} size={glyphSize} color="var(--ink)" strokeWidth={2.2} />
    </div>
  )
}

export function RowChevron() {
  return <Icon name="chevron-right" size={16} color="rgba(var(--ink-rgb), 0.5)" />
}
