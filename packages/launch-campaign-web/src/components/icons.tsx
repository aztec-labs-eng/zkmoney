/** Outline card icons. The design system's `chat-bubble` and `gift` are filled glyphs; the
 *  campaign cards use thin-stroke outlines, so they are drawn locally. */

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

/** Speech bubble with a tail at the bottom-left — the "share your @tag" step. */
export function MessageIcon({ size = 20 }: CardIconProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} {...STROKE} aria-hidden="true">
      <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v9a2.5 2.5 0 0 1-2.5 2.5H8.8L4 21.5Z" />
    </svg>
  )
}

/** Wrapped gift box — the "unlock early access" step. */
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
