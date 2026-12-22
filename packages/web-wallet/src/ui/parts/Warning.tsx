import type { CSSProperties, ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import copy from "./Warning.copy"

export type WarningTone = "warning" | "success" | "error" | "info"

const TONE_ICON: Record<WarningTone, string | undefined> = {
  success: "shield-check",
  warning: "alert-circle",
  error: "alert-triangle",
  info: undefined,
}

export function Warning({
  title,
  tone,
  role = "status",
  style,
  children,
  onDismiss,
  expanded,
  testId,
}: {
  title: ReactNode
  tone?: WarningTone
  role?: "status" | "note" | "alert"
  style?: CSSProperties
  children?: ReactNode
  onDismiss?: () => void
  expanded?: boolean
  testId?: string
}) {
  if (!children) {
    return (
      <p
        className="ww-withdraw__warning"
        data-tone={tone}
        role={role}
        style={style}
        data-testid={testId}
      >
        {title}
      </p>
    )
  }
  if (expanded) {
    return (
      <div
        className="ww-withdraw__warning"
        data-tone={tone}
        role={role}
        style={style}
        data-testid={testId}
      >
        <div className="ww-withdraw__warning-head">
          {TONE_ICON[tone ?? "warning"] && <Icon name={TONE_ICON[tone ?? "warning"]!} size={18} />}
          {title}
        </div>
        <div className="ww-withdraw__warning-body">{children}</div>
      </div>
    )
  }
  return (
    <details className="ww-withdraw__warning" data-tone={tone} role={role} style={style}>
      <summary className="ww-withdraw__warning-head">
        {TONE_ICON[tone ?? "warning"] && <Icon name={TONE_ICON[tone ?? "warning"]!} size={18} />}
        {title}
        <Icon name="chevron-down" size={16} className="ww-withdraw__warning-chevron" />
        {onDismiss && (
          <button
            type="button"
            className="zkm-btn-reset ww-withdraw__warning-dismiss"
            aria-label={copy.dismiss}
            onClick={(e) => {
              e.preventDefault()
              onDismiss()
            }}
          >
            <Icon name="x" size={14} strokeWidth={2.5} />
          </button>
        )}
      </summary>
      <div className="ww-withdraw__warning-body">{children}</div>
    </details>
  )
}
