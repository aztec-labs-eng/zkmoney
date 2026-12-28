import { useEffect, useState } from "react"
import { AccessibilityInfo } from "react-native"

/** Whether the phone asks for less motion: true until it answers, so no light starts only to stop. */
export function useReduceMotion() {
  return useAsksFor("isReduceMotionEnabled", "reduceMotionChanged")
}

/** Whether the phone asks for less transparency, as only iOS can: true until it answers. */
export function useReduceTransparency() {
  return useAsksFor("isReduceTransparencyEnabled", "reduceTransparencyChanged")
}

function useAsksFor(
  read: "isReduceMotionEnabled" | "isReduceTransparencyEnabled",
  event: "reduceMotionChanged" | "reduceTransparencyChanged",
) {
  const [reduce, setReduce] = useState(true)
  useEffect(() => {
    let current = true
    void AccessibilityInfo[read]().then((on) => {
      if (current) setReduce(on)
    })
    const change = AccessibilityInfo.addEventListener(event, setReduce)
    return () => {
      current = false
      change.remove()
    }
  }, [read, event])
  return reduce
}
