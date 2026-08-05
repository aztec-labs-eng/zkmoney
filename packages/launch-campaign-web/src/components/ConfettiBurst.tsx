import { useMemo } from "react"
import confetti from "../assets/confetti.webp"

const COLORS = ["#fe708b", "#56e79d", "#eed04e", "#47b3ff", "#ad33ff", "#ff9a4d"]

/**
 * One-shot confetti: the design's static scatter image plus a brief animated fall on mount.
 * `scope="screen"` sizes for a full screen (Screen 2), `scope="modal"` for success modals.
 */
export function ConfettiBurst({ scope = "modal" }: { scope?: "screen" | "modal" }) {
  const pieces = useMemo(
    () =>
      Array.from({ length: scope === "screen" ? 36 : 22 }, (_, i) => ({
        left: Math.random() * 100,
        delay: Math.random() * 0.4,
        duration: 1.6 + Math.random() * 1.2,
        size: 5 + Math.random() * 5,
        color: COLORS[i % COLORS.length],
        tilt: Math.random() * 360,
      })),
    [scope],
  )
  return (
    <div className={`lc-confetti lc-confetti--${scope}`} aria-hidden>
      <img className="lc-confetti__static" src={confetti} alt="" />
      {pieces.map((p, i) => (
        <span
          key={i}
          className="lc-confetti__piece"
          style={{
            left: `${p.left}%`,
            width: p.size,
            height: p.size * 0.45,
            background: p.color,
            transform: `rotate(${p.tilt}deg)`,
            animationDelay: `${p.delay}s`,
            animationDuration: `${p.duration}s`,
          }}
        />
      ))}
    </div>
  )
}
