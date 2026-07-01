import { requireNativeModule } from "expo"
import * as Clipboard from "expo-clipboard"

interface SecureClipboardNative {
  setString(value: string): Promise<void>
}

// Resolved lazily (never at import), so a mistimed import can't pin the
// fallback for the process. `undefined` = not yet resolved.
let nativeModule: SecureClipboardNative | null | undefined

function getNativeModule(): SecureClipboardNative | null {
  if (nativeModule === undefined) {
    try {
      nativeModule = requireNativeModule("SecureClipboard")
    } catch (err) {
      console.warn("[SecureClipboard] Native module unavailable:", err)
      nativeModule = null
    }
  }
  return nativeModule
}

/**
 * Copy a bearer value (paylink URL, receive address) to the iOS pasteboard with
 * `localOnly` + a short expiry — use instead of `expo-clipboard`, whose JS API
 * can't set those options. Fails closed on release builds (throws rather than a
 * plain cross-device write); degrades to `expo-clipboard` only in dev.
 */
export async function setSecureClipboardString(value: string): Promise<void> {
  const native = getNativeModule()
  if (native) return native.setString(value)
  if (typeof __DEV__ !== "undefined" && __DEV__) {
    await Clipboard.setStringAsync(value)
    return
  }
  throw new Error("SecureClipboard native module unavailable — refusing to copy bearer value insecurely")
}
