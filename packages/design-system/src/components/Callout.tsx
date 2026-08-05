import type { ReactNode } from "react"
import { Icon } from "./Icon"

export type CalloutTone = "info" | "success" | "warning" | "danger"

const TONE_ICON: Record<CalloutTone, string> = {
  info: "info-circle",
  success: "check-circle",
  warning: "alert-triangle",
  danger: "alert-octagon",
}

export interface CalloutProps {
  tone: CalloutTone
  title?: string
  /** Leading icon; defaults per tone. */
  icon?: string
  children: ReactNode
  /** Optional action row under the body (e.g. a dark PrimaryGradientButton). */
  action?: ReactNode
  className?: string
}

/**
 * Inline notice card for explanations, warnings and dead ends. Tone tints the
 * icon and surface; body copy stays secondary so the message reads calm.
 */
export function Callout({ tone, title, icon, children, action, className }: CalloutProps) {
  return (
    <div className={["zkm-callout", `zkm-callout--${tone}`, className].filter(Boolean).join(" ")}>
      <span className="zkm-callout__icon">
        <Icon name={icon ?? TONE_ICON[tone]} size={18} />
      </span>
      <div className="zkm-callout__content">
        {title && <span className="zkm-callout__title">{title}</span>}
        <div className="zkm-callout__body">{children}</div>
        {action && <div className="zkm-callout__action">{action}</div>}
      </div>
    </div>
  )
}
