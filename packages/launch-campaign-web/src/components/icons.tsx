import type { ReactNode } from "react"
import type { ShareTargetId } from "../lib/share"

export interface CardIconProps {
  size?: number
}

const STROKE = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const

/** Speech bubble with a tail at the bottom-left — the "share your @tag" callout. */
export function MessageIcon({ size = 20 }: CardIconProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} {...STROKE} aria-hidden="true">
      <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v9a2.5 2.5 0 0 1-2.5 2.5H8.8L4 21.5Z" />
    </svg>
  )
}

/** Wrapped gift box — the "unlock early access" callout and the invite flow. */
export function GiftIcon({ size = 20 }: CardIconProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} {...STROKE} aria-hidden="true">
      <path d="M12 7.4C10.4 7.4 8.4 7.1 8.4 5.5A1.8 1.8 0 0 1 12 5.1" />
      <path d="M12 7.4c1.6 0 3.6-.3 3.6-1.9A1.8 1.8 0 0 0 12 5.1" />
      <rect x="3.8" y="7.4" width="16.4" height="4.1" rx="1" />
      <path d="M5.6 11.5v7.9A1.6 1.6 0 0 0 7.2 21h9.6a1.6 1.6 0 0 0 1.6-1.6v-7.9" />
      <path d="M12 7.4V21" />
    </svg>
  )
}

/** The zk.money diamond, used as the Aztec-sale role mark. */
export function DiamondIcon({ size = 20 }: CardIconProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} {...STROKE} aria-hidden="true">
      <path d="M12 3.2 20.4 12 12 20.8 3.6 12Z" />
      <path d="M7.8 12 12 7.6l4.2 4.4L12 16.4Z" />
    </svg>
  )
}

/**
 * Share-sheet platform marks.
 *
 * Simplified geometric stand-ins, not the official logos — those need exporting from Figma or
 * licensing per brand before launch. X uses the design system's own `x-logo` glyph instead.
 */
const PLATFORM_GLYPHS: Record<Exclude<ShareTargetId, "x">, ReactNode> = {
  telegram: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M7.6 12.2l8.4-3.4-2.4 8.4-2.6-2.4-1.6 1.4v-2.6Z" />
    </>
  ),
  whatsapp: (
    <>
      <path d="M12 3.4a8.6 8.6 0 0 1 7 13.6L20 21l-4.2-1a8.6 8.6 0 1 1-3.8-16.6Z" />
      <path d="M9.4 9.2c0 3 2.4 5.4 5.4 5.4l.8-1.4-1.8-.8-.9 1a4.6 4.6 0 0 1-2-2l1-.9-.8-1.8Z" />
    </>
  ),
  signal: (
    <>
      <path d="M12 3.6a8.4 8.4 0 0 1 3.6 16l-4 1.1a8.4 8.4 0 0 1 .4-17.1Z" />
      <path d="M8.8 10.6h6.4M8.8 13.8h4.2" />
    </>
  ),
  discord: (
    <>
      <path d="M8.6 6.4A13 13 0 0 1 12 6a13 13 0 0 1 3.4.4l2.2 1.2c1.6 2.6 2.2 5.6 2 8.8l-2.8 1.8-1.2-1.8" />
      <path d="M8.6 6.4 6.4 7.6c-1.6 2.6-2.2 5.6-2 8.8l2.8 1.8 1.2-1.8" />
      <path d="M8.4 16.2a11 11 0 0 0 7.2 0" />
      <circle cx="9.6" cy="12.4" r="1.1" />
      <circle cx="14.4" cy="12.4" r="1.1" />
    </>
  ),
  reddit: (
    <>
      <path d="M4.4 13.2c0-2.7 3.4-4.8 7.6-4.8s7.6 2.1 7.6 4.8-3.4 4.8-7.6 4.8-7.6-2.1-7.6-4.8Z" />
      <path d="M12 8.4 13 3.8l3.4.8" />
      <circle cx="16.4" cy="4.6" r="1.2" />
      <path d="M9.6 12.8h.1M14.4 12.8h.1" />
      <path d="M9.8 15.2a4.4 4.4 0 0 0 4.4 0" />
    </>
  ),
}

export function PlatformIcon({
  target,
  size = 22,
}: {
  target: Exclude<ShareTargetId, "x">
  size?: number
}) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} {...STROKE} aria-hidden="true">
      {PLATFORM_GLYPHS[target]}
    </svg>
  )
}
