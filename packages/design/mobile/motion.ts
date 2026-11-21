import { useEffect, useState } from "react"
import { AccessibilityInfo } from "react-native"

/** The phone asks for less motion: iOS's Reduce Motion, Android's Remove animations. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    let live = true
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => {
      if (live) setReduced(on)
    })
    const change = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced)
    return () => {
      live = false
      change.remove()
    }
  }, [])
  return reduced
}
