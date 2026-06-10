import { useEffect, useRef } from "react"
import { addShakeListener } from "../../modules/shake"
import { resetApp } from "../utils/resetApp"

/**
 * Release-build-only "shake to reset" gesture. Shaking the device anywhere in
 * the app surfaces the reset-account confirmation prompt (`resetApp`, which
 * shows its own Alert before wiping anything).
 *
 * Gated on `!__DEV__`: in Debug builds the shake gesture already opens the
 * React Native dev menu, so we leave it untouched there and don't attach a
 * listener at all. The visible reset entry points (Profile, boot-error screen)
 * remain available in every build.
 */
export function useShakeToReset() {
  // Guard against a second shake stacking another Alert while the first
  // confirmation is still on screen.
  const promptingRef = useRef(false)

  useEffect(() => {
    if (__DEV__) return

    let timer: ReturnType<typeof setTimeout> | undefined

    const unsubscribe = addShakeListener(() => {
      // Debounce: a single vigorous shake can emit several `motionShake`
      // events; ignore repeats for a beat so we don't stack confirmation
      // Alerts on top of each other.
      if (promptingRef.current) return
      promptingRef.current = true
      resetApp()
      timer = setTimeout(() => {
        promptingRef.current = false
      }, 1500)
    })

    return () => {
      unsubscribe()
      if (timer) clearTimeout(timer)
    }
  }, [])
}
