import { useEffect, useState } from "react"
import { AccessibilityInfo } from "react-native"

/** Whether the phone asks for less motion: true until it answers, so no light starts only to stop. */
export function useReduceMotion() {
  const [reduce, setReduce] = useState(true)
  useEffect(() => {
    let current = true
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => {
      if (current) setReduce(on)
    })
    const change = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce)
    return () => {
      current = false
      change.remove()
    }
  }, [])
  return reduce
}
