import { requireNativeModule } from "expo"

/**
 * JS bridge to the native `ObsidionShake` module (see
 * `modules/native-ui/ios/Bridge/Shared/NativeShakeModule.swift`). The native
 * side emits an `onShake` event whenever the device is physically shaken,
 * detected app-wide via `ShakeDetectingWindow`. Unlike React Native's built-in
 * shake handling (dev menu only), this fires in Release builds too.
 */
interface ShakeNativeModule {
  addListener(eventName: "onShake", listener: () => void): { remove(): void }
}

let nativeModule: ShakeNativeModule | null = null
try {
  nativeModule = requireNativeModule("ObsidionShake")
} catch (err) {
  console.warn("[Shake] Native module not available:", err)
}

/**
 * Subscribe to device-shake events. Returns an unsubscribe function. No-ops
 * (returning a no-op disposer) when the native module is unavailable, e.g. on
 * platforms without the native build.
 */
export function addShakeListener(listener: () => void): () => void {
  if (!nativeModule) return () => {}
  const subscription = nativeModule.addListener("onShake", listener)
  return () => subscription.remove()
}
