import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import styles from "./RingLoader.module.css"
import { useDomEffect } from "../../useDomEffect"

/**
 * Bridging: the front and back faces flip. Arriving: the landing coin breathes. Arrived and failed:
 * stopped, marked with a check or a "!".
 */
export type RingPhase = "bridging" | "arriving" | "arrived" | "failed"

/** The token size the ring's faces are drawn at. */
export const RING_TOKEN_SIZE = 72

const reducedMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

/**
 * A transfer's progress ring. Every layer stays mounted so a phase change transitions. Leaving
 * bridging, the flip runs on to its front face before the ring shows the new phase.
 */
export function RingLoader({
  phase,
  onSettled,
  front,
  back,
  landing,
}: {
  phase: RingPhase
  /** Called with each phase the ring shows, once it shows it. */
  onSettled?: (phase: RingPhase) => void
  /** The flipper's two faces, drawn at `RING_TOKEN_SIZE`. */
  front: ReactNode
  back: ReactNode
  /** The landing icon, drawn at `RING_TOKEN_SIZE`. */
  landing: ReactNode
}) {
  const gradient = useId()
  const flipper = useRef<HTMLSpanElement>(null)
  const center = useRef<HTMLDivElement>(null)
  const [displayed, setDisplayed] = useState(phase)
  // Leaving bridging waits for the flip to end on its front face; leaving arriving, for the
  // breathe to end at its initial size.
  const waitOn =
    displayed === phase
      ? undefined
      : displayed === "bridging"
      ? flipper
      : displayed === "arriving" && phase !== "bridging"
      ? center
      : undefined
  if (displayed !== phase && !waitOn) setDisplayed(phase)
  useDomEffect(() => {
    const el = waitOn?.current
    if (!el) return
    const settle = (e: AnimationEvent) => e.target === el && setDisplayed(phase)
    el.addEventListener("animationiteration", settle)
    return () => el.removeEventListener("animationiteration", settle)
  }, [waitOn, phase])
  const shown = reducedMotion() ? phase : displayed
  useEffect(() => onSettled?.(shown), [shown, onSettled])
  return (
    <div className={styles.ring} data-phase={shown} aria-hidden>
      <span className={styles.ripple} />
      <span className={styles.ripple} />
      <svg className={styles.track} viewBox="0 0 136 136">
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" className={styles.stopA} />
            <stop offset="1" className={styles.stopB} />
          </linearGradient>
        </defs>
        <circle className={styles.rail} cx="68" cy="68" r="62" />
        <circle className={styles.arc} cx="68" cy="68" r="62" stroke={`url(#${gradient})`} />
      </svg>
      <div ref={center} className={styles.center}>
        <span ref={flipper} className={`${styles.token} ${styles.flipper}`}>
          <span className={styles.face}>{front}</span>
          <span className={`${styles.face} ${styles.back}`}>{back}</span>
        </span>
        <span className={`${styles.token} ${styles.dest}`}>
          <span className={styles.coin}>{landing}</span>
          <span className={`${styles.mark} ${styles.check}`}>
            <Icon name="check" size={14} color="var(--surface-sheet)" strokeWidth={3} />
          </span>
          <span className={`${styles.mark} ${styles.alert}`}>!</span>
        </span>
      </div>
    </div>
  )
}
