import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { GradientText, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { RingLoader, type RingPhase } from "./RingLoader"
import styles from "./RingStage.module.css"

export { RING_TOKEN_SIZE, type RingPhase } from "./RingLoader"

/** The ring takes a new phase halfway through the old block's fade-out. */
const RING_LAG_MS = 150
/** The new block fades in 100ms after the old one's 300ms fade-out ends. */
const IN_AT_MS = 400
/** The arc's closing sweep, which the arrived block waits for. */
const ARC_CLOSE_MS = 900

const reducedMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

/** For the sheet that shows the stage: its spacing and desktop width. */
export const ringStageSheet = styles.sheet

/** One phase's words and action under the ring. */
export interface RingStageBlock {
  key: string
  /** `live`: a blinking blue dot; `done`: a steady green one. */
  chip?: { text: string; tone: "live" | "done" }
  title: string
  line: string
  /** A second line under `line`, such as a time estimate. */
  subline?: string
  note?: ReactNode
  /** Shows the note as a banner: yellow with a warning sign, or grey with a blinking green dot. */
  noteTone?: "warning" | "wait"
  button?: { label: string; onClick: () => void }
}

/**
 * A ring loader over every phase's block, stacked in one cell so the stage keeps the tallest
 * one's height and the ring never moves. On a change the old block fades out, then the `active`
 * block fades in; a newer change skips the ones before it.
 */
export function RingStage({
  active,
  ring,
  front,
  back,
  landing,
  blocks,
}: {
  active: string
  ring: RingPhase
  front: ReactNode
  back: ReactNode
  landing: ReactNode
  blocks: readonly RingStageBlock[]
}) {
  const [lagged, setLagged] = useState(ring)
  useEffect(() => {
    if (lagged === ring) return
    const timer = setTimeout(() => setLagged(ring), RING_LAG_MS)
    return () => clearTimeout(timer)
  }, [ring, lagged])
  const reduced = reducedMotion()
  const shownRing = reduced ? ring : lagged

  // No block shows between a change and the ring settling on it.
  const [target, setTarget] = useState(active)
  const [current, setCurrent] = useState<string | null>(active)
  if (target !== active) {
    setTarget(active)
    setCurrent(null)
  }
  const changedAt = useRef(0)
  useEffect(() => {
    changedAt.current = performance.now()
  }, [active])
  const [settled, setSettled] = useState<{ ring: RingPhase; at: number }>()
  const onSettled = useCallback(
    (phase: RingPhase) => setSettled({ ring: phase, at: performance.now() }),
    [],
  )
  useEffect(() => {
    // Only arrived waits for the ring, then for its arc to close.
    const waits = ring === "arrived"
    if (current !== null || (waits && settled?.ring !== ring)) return
    const due = Math.max(
      changedAt.current + IN_AT_MS,
      waits && settled ? settled.at + ARC_CLOSE_MS : 0,
    )
    const timer = setTimeout(() => setCurrent(active), Math.max(0, due - performance.now()))
    return () => clearTimeout(timer)
  }, [current, settled, ring, active])
  const shownBlock = reduced ? active : current

  return (
    <div className={styles.stage}>
      <RingLoader
        phase={shownRing}
        onSettled={onSettled}
        front={front}
        back={back}
        landing={landing}
      />
      <div className={styles.blocks}>
        {blocks.map((block) => {
          const shown = block.key === shownBlock
          return (
            <div
              key={block.key}
              className={styles.block}
              data-active={shown || undefined}
              aria-hidden={!shown || undefined}
              inert={!shown}
            >
              {block.chip && (
                <p className={styles.chip} data-tone={block.chip.tone}>
                  {block.chip.text}
                </p>
              )}
              <div className={styles.text}>
                <GradientText size={24} weight={700}>
                  {block.title}
                </GradientText>
                <div className={styles.lines}>
                  <p className={styles.line}>{block.line}</p>
                  {block.subline && <p className={styles.line}>{block.subline}</p>}
                </div>
              </div>
              {block.note && (
                <p className={styles.note} data-tone={block.noteTone}>
                  {block.noteTone && (
                    <span className={styles.mark}>
                      <Icon name="alert-triangle" size={22} />
                      {/* The blink animates the dot; the slot's span fades it. */}
                      <span>
                        <span className={styles.dot} />
                      </span>
                    </span>
                  )}
                  <span>{block.note}</span>
                </p>
              )}
              {block.button && (
                <PrimaryGradientButton
                  className={styles.button}
                  title={block.button.label}
                  onClick={block.button.onClick}
                />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
