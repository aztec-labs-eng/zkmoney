import { useEffect, useRef } from "react"
import { addShakeListener } from "../../modules/shake"
import { resetApp } from "../utils/resetApp"

type ShakeHandler = () => void

// Screen-scoped override for the global shake gesture. While a handler is
// registered, a shake runs it instead of the reset prompt. Last registration
// wins — meant for a single screen at a time (currently onboarding's
// shake-to-create-passkey beta escape hatch).
let shakeOverride: ShakeHandler | null = null

/**
 * Replace the global shake-to-reset behavior with `handler` while the calling
 * component is mounted (pass `null` to keep the default). Same `!__DEV__`
 * caveat as `useShakeToReset`: in Debug builds the shake opens the dev menu
 * and no listener exists, so overrides only take effect in Release builds.
 */
export function useShakeOverride(handler: ShakeHandler | null) {
  useEffect(() => {
    shakeOverride = handler
    return () => {
      shakeOverride = null
    }
  }, [handler])
}

/**
 * Release-build-only "shake to reset" gesture. Shaking the device anywhere in
 * the app surfaces the reset-account confirmation prompt (`resetApp`, which
 * shows its own Alert before wiping anything) — unless a screen has installed
 * a `useShakeOverride` handler, which then runs instead.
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
      // Alerts (or override actions) on top of each other.
      if (promptingRef.current) return
      promptingRef.current = true
      ;(shakeOverride ?? resetApp)()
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
