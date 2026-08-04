import { memo, type CSSProperties } from "react"

const COLORS = [
  "var(--purple-500)",
  "var(--blue-500)",
  "var(--accent-green)",
  "var(--accent-gold)",
  "var(--accent-pink)",
]

const PIECES = 40

/**
 * One-shot confetti burst. Positions and spin are derived from the piece index so the burst is
 * stable across renders, and the animation does not repeat. Memoised because it takes no props and
 * the screens it sits on re-render on a timer.
 */
export const Confetti = memo(function Confetti() {
  return (
    <div className="lc-confetti" aria-hidden="true">
      {Array.from({ length: PIECES }, (_, index) => (
        <span
          key={index}
          className="lc-confetti__piece"
          style={
            {
              "left": `${(index * 37) % 100}%`,
              "backgroundColor": COLORS[index % COLORS.length],
              "animationDelay": `${(index % 10) * 0.09}s`,
              // Consumed by the lc-fall keyframes, which own `transform` outright.
              "--lc-spin": `${(index * 47) % 360}deg`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  )
})
