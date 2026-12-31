package money.zk.walletengine

import android.app.Activity
import org.json.JSONObject

/**
 * What answers a passkey request in Credential Manager's place, in the same WebAuthn JSON. Each
 * build type defines `passkeyStandIn`: `src/debug` has `SoftwarePasskeys`, and `src/release` null.
 */
internal interface PasskeyStandIn {
  /** Whether this device and a page of the passkey domain `rpId` may use it. */
  fun serves(rpId: String?): Boolean

  /** Whether it answers now for `rpId`, once the page has loaded and named its network. */
  suspend fun answers(rpId: String): Boolean

  /** A new passkey's registration JSON for creation `options`, or null when the tester cancels. */
  suspend fun create(options: JSONObject, activity: Activity): String?

  /** A passkey's assertion JSON for request `options`, or null when the tester cancels. */
  suspend fun get(options: JSONObject, activity: Activity): String?
}
