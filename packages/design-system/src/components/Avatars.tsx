import type { CSSProperties } from "react"

export interface GradientInitialAvatarProps {
  name: string
  tone?: "friend" | "other"
  size?: number
  ringed?: boolean
  className?: string
  style?: CSSProperties
}

export function GradientInitialAvatar({
  name,
  tone = "friend",
  size = 40,
  ringed = false,
  className,
  style,
}: GradientInitialAvatarProps) {
  const ringWidth = size * 0.039
  const ringInset = ringed ? Math.max(2, size * 0.05) : 0
  const fontSize = (size - ringInset * 2) * 0.42
  const initial = (name.trim().replace(/^@/, "")[0] ?? "?").toUpperCase()
  return (
    <div
      className={["zkm-avatar", "zkm-avatar__disc", `zkm-avatar--${tone}`, className]
        .filter(Boolean)
        .join(" ")}
      style={{
        width: size,
        height: size,
        boxSizing: "border-box",
        padding: ringInset,
        backgroundClip: "content-box",
        boxShadow: ringed ? `inset 0 0 0 ${ringWidth}px #fff` : undefined,
        fontSize,
        ...style,
      }}
    >
      {initial}
    </div>
  )
}

export interface StoryRingAvatarProps {
  name: string
  size?: number
  ringWidth?: number
  ringGap?: number
  hasUnviewedStory?: boolean
  unviewedRingColor?: string
  showNotificationDot?: boolean
  notificationDotColor?: string
  className?: string
}

export function StoryRingAvatar({
  name,
  size = 48,
  ringWidth = 2,
  ringGap = 2,
  hasUnviewedStory = true,
  unviewedRingColor = "var(--accent-gold)",
  showNotificationDot = false,
  notificationDotColor = "#F1F332",
  className,
}: StoryRingAvatarProps) {
  const outer = size + (ringWidth + ringGap) * 2
  const dot = Math.max(6, size * 0.18)
  const initial = (name.trim().replace(/^@/, "")[0] ?? "?").toUpperCase()
  return (
    <div
      className={["zkm-story-avatar", "zkm-avatar__disc", className].filter(Boolean).join(" ")}
      style={{
        width: outer,
        height: outer,
        boxSizing: "border-box",
        padding: ringWidth + ringGap,
        background: "var(--gradient-brand)",
        backgroundClip: "content-box",
        boxShadow: `inset 0 0 0 ${ringWidth}px ${hasUnviewedStory ? unviewedRingColor : "#fff"}`,
        fontSize: size * 0.42,
      }}
    >
      {initial}
      {showNotificationDot && (
        <span
          className="zkm-story-avatar__dot"
          style={{ width: dot, height: dot, background: notificationDotColor }}
        />
      )}
    </div>
  )
}
