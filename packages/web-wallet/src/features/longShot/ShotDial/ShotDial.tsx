/**
 * The dial: a ring whose green arc, clockwise from the top, is the shot's chance, and a needle. The needle rests while
 * the bet proves, spins while its round is pending, then, once `landed` is known, turns to where the draw fell (inside
 * the arc wins) before `onLanded`. CSS runs the motion.
 */
import type { AnimationEvent, CSSProperties } from "react"
import styles from "./ShotDial.module.css"

/** The ring's radius and circumference, in the 100-unit view box. */
const R = 40
const C = 2 * Math.PI * R

export type DialPhase = "still" | "resting" | "spinning" | "landing" | "landed"

export function ShotDial({
  chance,
  size,
  phase = "still",
  landed,
  onLanded,
}: {
  /** The share of the ring that wins, from 0 to 1. */
  chance: number
  size: number
  /** `still` shows no needle; `landing` and `landed` point it at `landed`. */
  phase?: DialPhase
  /** Where the draw fell, from 0 to 1. */
  landed?: number
  onLanded?: () => void
}) {
  const turned = (phase === "landing" || phase === "landed") && landed !== undefined
  const style = turned ? ({ "--to": `${720 + landed * 360}deg` } as CSSProperties) : undefined
  const ended = (e: AnimationEvent) => {
    if (phase === "landing" && e.target === e.currentTarget) onLanded?.()
  }
  return (
    <svg
      className={`${styles.dial} ${styles[phase]}`}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden="true"
    >
      <circle className={styles.track} cx="50" cy="50" r={R} />
      <circle
        className={styles.arc}
        cx="50"
        cy="50"
        r={R}
        strokeDasharray={`${Math.max(chance * C, 0.001)} ${C}`}
      />
      {phase !== "still" && (phase !== "landed" || turned) && (
        <g className={styles.needle} style={style} onAnimationEnd={ended}>
          <line x1="50" y1="50" x2="50" y2="16" />
          <circle cx="50" cy="50" r="5" />
        </g>
      )}
    </svg>
  )
}
