import { requireNativeModule } from "expo"
import * as Clipboard from "expo-clipboard"

interface SecureClipboardNative {
  setString(value: string): Promise<void>
}

// Resolved lazily on first use (a user tap), never at import — the native
// registry is guaranteed ready by then, and a mistimed import can't pin the
// insecure fallback for the whole process. `undefined` = not yet resolved.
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
 * Copy a bearer value to the iOS pasteboard with Universal Clipboard sync
 * disabled (`localOnly`) and a short expiration. Use this instead of
 * `expo-clipboard` for anything sensitive — paylink claim URLs, one-time
 * receive addresses — since expo-clipboard's JS API can't set UIPasteboard's
 * `localOnly`/`expirationDate` options.
 *
 * Fails **closed**: if the native module is missing on a release build we throw
 * rather than silently downgrade to a plain (cross-device-syncing) write, which
 * would reintroduce the exact leak this helper exists to close. In dev
 * (Metro without a native rebuild) we degrade to `expo-clipboard` so copy still
 * works locally, where Universal Clipboard isn't a concern.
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
