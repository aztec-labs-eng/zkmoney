import { useMemo } from "react"

// Palette matched to the design's confetti scatter (frames 2, success modals).
const COLORS = ["#ff4f79", "#ff8a3d", "#ffd43d", "#58e07c", "#3da9ff", "#b44dff", "#ff4fd8", "#7ce8e0"]

type Piece = {
  kind: "quad" | "ribbon"
  left: number
  top: number
  delay: number
  duration: number
  size: number
  color: string
  tilt: number
  sway: number
  rx: number
  ry: number
  spin: number
}

function makePieces(quads: number, ribbons: number): Piece[] {
  return Array.from({ length: quads + ribbons }, (_, i): Piece => {
    const ribbon = i >= quads
    return {
      kind: ribbon ? "ribbon" : "quad",
      left: Math.random() * 100,
      top: Math.random() * 42,
      delay: Math.random() * 0.7,
      duration: 2.2 + Math.random() * 1.6,
      size: ribbon ? 26 + Math.random() * 22 : 6 + Math.random() * 8,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      tilt: Math.random() * 360,
      sway: -40 + Math.random() * 80,
      rx: Math.random(),
      ry: Math.random(),
      spin: 0.9 + Math.random() * 1.4,
    }
  })
}

/** Curled streamer, the ribbon shape from the design's confetti. */
function Ribbon({ size, color }: { size: number; color: string }) {
  return (
    <svg width={size * 0.45} height={size} viewBox="0 0 18 40" fill="none">
      <path
        d="M9 2 C 16 7, 2 12, 9 17 S 16 27, 9 32 S 4 37, 9 38"
        stroke={color}
        strokeWidth={4.5}
        strokeLinecap="round"
      />
    </svg>
  )
}

/**
 * One-shot confetti matching the design's scatter: tilted quads + curled ribbons that fall, spin,
 * and fade. Purely generated, no background image. `scope="screen"` sizes for a full screen
 * (Screen 2), `scope="modal"` for success modals.
 */
export function ConfettiBurst({ scope = "modal" }: { scope?: "screen" | "modal" }) {
  const pieces = useMemo(
    () => (scope === "screen" ? makePieces(56, 12) : makePieces(26, 6)),
    [scope],
  )
  return (
    <div className={`lc-confetti lc-confetti--${scope}`} aria-hidden>
      {pieces.map((p, i) => (
        <span
          key={i}
          className="lc-confetti__piece"
          style={
            {
              left: `${p.left}%`,
              top: `${p.top}%`,
              animationDelay: `${p.delay}s`,
              animationDuration: `${p.duration}s`,
              "--lc-sway": `${p.sway}px`,
            } as React.CSSProperties
          }
        >
          <span
            className="lc-confetti__spin"
            style={
              {
                transform: `rotate(${p.tilt}deg)`,
                animationDuration: `${p.spin}s`,
                "--lc-rx": p.rx,
                "--lc-ry": p.ry,
              } as React.CSSProperties
            }
          >
            {p.kind === "ribbon" ? (
              <Ribbon size={p.size} color={p.color} />
            ) : (
              <span
                className="lc-confetti__quad"
                style={{ width: p.size, height: p.size * (0.55 + Math.random() * 0.45), background: p.color }}
              />
            )}
          </span>
        </span>
      ))}
    </div>
  )
}
