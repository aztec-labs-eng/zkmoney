const COLORS = [
  "var(--purple-500)",
  "var(--blue-500)",
  "var(--accent-green)",
  "var(--accent-gold)",
  "var(--accent-pink)",
]

const PIECES = 40

/**
 * One-shot confetti burst. Positions are derived from the piece index so the burst is stable
 * across renders, and the animation does not repeat.
 */
export function Confetti() {
  return (
    <div className="lc-confetti" aria-hidden="true">
      {Array.from({ length: PIECES }, (_, index) => (
        <span
          key={index}
          className="lc-confetti__piece"
          style={{
            left: `${(index * 37) % 100}%`,
            backgroundColor: COLORS[index % COLORS.length],
            animationDelay: `${(index % 10) * 0.09}s`,
            transform: `rotate(${(index * 47) % 360}deg)`,
          }}
        />
      ))}
    </div>
  )
}
