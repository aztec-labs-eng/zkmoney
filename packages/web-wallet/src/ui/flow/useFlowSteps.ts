import { useEffect, useState } from "react"
import type { AnimationEvent } from "react"
import styles from "./flow.module.css"

/** The picker's exit, as `step-down` runs it. */
const PICKER_EXIT_MS = 120

const reducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

/**
 * Picks how each step enters a flow card. Steps slide sideways by depth; the picker rises from
 * below and sinks on close, then the step under it fades in. `key` and `depth` are the step under
 * the picker; `picking` is whether the picker is open.
 */
export function useFlowSteps({
  key,
  depth,
  picking,
}: {
  key: string
  depth: number
  picking: boolean
}): {
  /** The picker is open or still sliding out. */
  showPicker: boolean
  /** The shown step's key. */
  key: string
  /** The card's direction class. */
  dir: string
} {
  // The closed picker stays on screen while it slides out; opening it again cancels the exit.
  const [leaving, setLeaving] = useState(false)
  const [wasPicking, setWasPicking] = useState(picking)
  if (picking !== wasPicking) {
    setWasPicking(picking)
    setLeaving(!picking)
  }
  useEffect(() => {
    if (!leaving) return
    const id = setTimeout(() => setLeaving(false), reducedMotion() ? 0 : PICKER_EXIT_MS)
    return () => clearTimeout(id)
  }, [leaving])

  const showPicker = picking || leaving
  const shown = showPicker ? "picker" : key
  const shownDepth = depth + (showPicker ? 1 : 0)
  const [seen, setSeen] = useState({ key: shown, depth: shownDepth, dir: "" })
  if (seen.key !== shown) {
    const dir =
      shown === "picker"
        ? styles.up!
        : seen.key === "picker"
        ? styles.settle!
        : shownDepth < seen.depth
        ? styles.back!
        : styles.fwd!
    setSeen({ key: shown, depth: shownDepth, dir })
  }
  return { showPicker, key: shown, dir: leaving ? styles.down! : seen.dir }
}

const ENTRANCES = new Set([
  styles["step-fwd"],
  styles["step-back"],
  styles["step-up"],
  styles["fade-in"],
])

/**
 * Keeps a finished entrance finished. A dialog shown again (the passkey prompt lowers every sheet
 * to non-modal) restarts every animation its content still declares; an inline `none` outlives that.
 */
export function settleStep(e: AnimationEvent<HTMLElement>): void {
  if (!ENTRANCES.has(e.animationName)) return
  ;(e.target as HTMLElement).style.animation = "none"
}
