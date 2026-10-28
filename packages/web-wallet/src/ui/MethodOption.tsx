import type { ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import glowBlue from "../assets/deposit/glow-blue.svg"
import glowGreen from "../assets/deposit/glow-green.svg"
import glowPurple from "../assets/deposit/glow-purple.svg"

const GLOWS = { blue: glowBlue, green: glowGreen, purple: glowPurple } as const

/**
 * A card that opens a way to move funds. Plain, it is a row with an icon and a chevron, the
 * recommended one framed; with a `glow` it is the page's entry banner, the glow naming the kind.
 */
export function MethodOption({
  icon,
  title,
  body,
  recommended = false,
  glow,
  onOpen,
  testId,
  children,
}: {
  icon?: ReactNode
  title: string
  body: string
  recommended?: boolean
  glow?: keyof typeof GLOWS
  onOpen: () => void
  testId?: string
  children?: ReactNode
}) {
  if (glow)
    return (
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-method-banner"
        data-testid={testId}
        onClick={onOpen}
      >
        <img className="ww-method-banner__glow" src={GLOWS[glow]} alt="" />
        <span className="ww-method-banner__text">
          <b>{title}</b>
          <span>{body}</span>
        </span>
        {children}
      </button>
    )
  return (
    <button
      type="button"
      className={
        "zkm-btn-reset zkm-pressable ww-deposit__connect" +
        (recommended ? " ww-paymethod--best" : "")
      }
      style={{ position: "relative" }}
      data-testid={testId}
      onClick={onOpen}
    >
      <span className="ww-deposit__connect-icon" style={{ alignSelf: "flex-start" }}>
        {icon}
      </span>
      <span className="ww-deposit__connect-text">
        <b>{title}</b>
        <span style={{ lineHeight: 1.4 }}>{body}</span>
        {children}
      </span>
      <span style={{ marginLeft: "auto", flexShrink: 0, display: "flex" }}>
        <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
      </span>
    </button>
  )
}
