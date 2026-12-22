import { useState } from "react"
import type { AnimationEvent } from "react"
import styles from "./flow.module.css"

export type StepDir = "fwd" | "back" | "up" | "settle" | ""

export function useStepDir(key: string, depth: number): StepDir {
  const [seen, setSeen] = useState<{ key: string; depth: number; dir: StepDir }>({
    key,
    depth,
    dir: "",
  })
  if (seen.key !== key) setSeen({ key, depth, dir: depth < seen.depth ? "back" : "fwd" })
  return seen.key === key ? seen.dir : depth < seen.depth ? "back" : "fwd"
}

export function useFlowSteps({
  key,
  depth,
  picking,
  opensOnPicker = false,
}: {
  key: string
  depth: number
  picking: boolean
  opensOnPicker?: boolean
}): {
  showPicker: boolean
  key: string
  dir: StepDir
} {
  const shown = picking ? "picker" : key
  const shownDepth = depth + (picking ? 1 : 0)
  const [seen, setSeen] = useState<{ key: string; depth: number; dir: StepDir }>({
    key: shown,
    depth: shownDepth,
    dir: picking || opensOnPicker ? "up" : "",
  })
  if (seen.key !== shown) {
    const dir: StepDir =
      shown === "picker"
        ? "up"
        : seen.key === "picker"
        ? "settle"
        : shownDepth < seen.depth
        ? "back"
        : "fwd"
    setSeen({ key: shown, depth: shownDepth, dir })
  }
  return { showPicker: picking, key: shown, dir: seen.dir }
}

const ENTRANCES: ReadonlySet<string> = new Set([
  styles["step-fwd"],
  styles["step-back"],
  styles["step-up"],
  styles["fade-in"],
])

export function settleStep(e: AnimationEvent<HTMLElement>): void {
  if (!ENTRANCES.has(e.animationName)) return
  ;(e.target as HTMLElement).style.animation = "none"
}
