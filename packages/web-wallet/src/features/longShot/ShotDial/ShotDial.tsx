/**
 * The target wheel: a precision-ticked ring whose glowing emerald wedge, clockwise from the top, is the shot's win
 * zone, and a pointer needle. It rests while proving, spins briskly while waiting, accelerates in final countdown
 * tension, then decelerates over five full turns to the exact draw angle before calling `onLanded`. CSS runs all motion.
 */
import type { AnimationEvent, CSSProperties } from "react"
import styles from "./ShotDial.module.css"

/** The ring's radius and circumference, in the 100-unit view box. */
const R = 39
const C = 2 * Math.PI * R

/** Sixty outer degree ticks computed once as pure geometry. */
const TICKS = Array.from({ length: 60 }, (_, i) => {
  const angle = (i * 6 - 90) * (Math.PI / 180)
  const major = i % 5 === 0
  const inner = major ? 44 : 45.8
  const outer = 48.2
  return {
    i,
    major,
    x1: 50 + inner * Math.cos(angle),
    y1: 50 + inner * Math.sin(angle),
    x2: 50 + outer * Math.cos(angle),
    y2: 50 + outer * Math.sin(angle),
  }
})

/** SVG path for the clockwise win wedge from 12 o'clock. */
function wedgePath(chance: number): string {
  const clamped = Math.max(0.008, Math.min(0.999, chance))
  const theta = -Math.PI / 2 + clamped * 2 * Math.PI
  const x = 50 + R * Math.cos(theta)
  const y = 50 + R * Math.sin(theta)
  const large = clamped > 0.5 ? 1 : 0
  return `M 50 50 L 50 ${50 - R} A ${R} ${R} 0 ${large} 1 ${x.toFixed(3)} ${y.toFixed(3)} Z`
}

export type DialPhase = "still" | "resting" | "spinning" | "tension" | "landing" | "landed"

export function ShotDial({
  chance,
  size,
  phase = "still",
  landed,
  outcome,
  centerLabel,
  centerSub,
  onLanded,
}: {
  /** The share of the ring that wins, from 0 to 1. */
  chance: number
  /** Diameter, px. */
  size: number
  phase?: DialPhase
  /** Where the draw landed, from 0 to 1, clockwise from the top: below `chance` wins. */
  landed?: number
  /** Outcome styling once the needle has stopped. */
  outcome?: "won" | "lost"
  /** Optional big hub readout when the wheel is stationary (e.g. "10x"). */
  centerLabel?: string
  /** Optional small sub-readout in the hub (e.g. "10%"). */
  centerSub?: string
  onLanded?: () => void
}) {
  const turned = landed !== undefined
  const style = turned ? ({ "--to": `${landed * 360}deg` } as CSSProperties) : undefined
  const ended = (e: AnimationEvent<SVGGElement>) => {
    if (phase === "landing" && e.target === e.currentTarget) onLanded?.()
  }
  const classes = [
    styles.dial,
    styles[phase],
    outcome === "won" ? styles.won : outcome === "lost" ? styles.lost : "",
  ]
    .filter(Boolean)
    .join(" ")
  const showHub = phase === "still" && (centerLabel || centerSub)
  const showNeedle = phase !== "still" && (phase !== "landed" || turned)

  return (
    <svg className={classes} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <circle className={styles.aura} cx="50" cy="50" r="49" />
      {size > 48 &&
        TICKS.map((t) => (
          <line
            key={t.i}
            className={t.major ? styles.tickMajor : styles.tick}
            x1={t.x1}
            y1={t.y1}
            x2={t.x2}
            y2={t.y2}
          />
        ))}
      <path className={styles.wedge} d={wedgePath(chance)} />
      <circle className={styles.track} cx="50" cy="50" r={R} />
      <circle
        className={styles.arc}
        cx="50"
        cy="50"
        r={R}
        strokeDasharray={`${Math.max(chance * C, 1.4)} ${C}`}
      />
      {showHub && (
        <g>
          <circle className={styles.hubBg} cx="50" cy="50" r="21" />
          {centerLabel && (
            <text className={styles.hubLabel} x="50" y={centerSub ? "49.5" : "54"}>
              {centerLabel}
            </text>
          )}
          {centerSub && (
            <text className={styles.hubSub} x="50" y="59.5">
              {centerSub}
            </text>
          )}
        </g>
      )}
      {showNeedle && (
        <g className={styles.needle} style={style} onAnimationEnd={ended}>
          <path className={styles.trail} d="M 30 16.5 A 39 39 0 0 1 50 11" />
          <polygon className={styles.pointer} points="50,11 53.2,48 46.8,48" />
          <circle className={styles.tip} cx="50" cy="13" r="2.6" />
          <circle className={styles.pivot} cx="50" cy="50" r="5" />
        </g>
      )}
    </svg>
  )
}
