package money.zk.walletengine

import android.content.Context
import org.json.JSONObject

/**
 * The app's version and build number, from its package: `versionName` and `longVersionCode`.
 * Settings shows them, and the page asks for them with the platform, for the error reports it sends
 * (internal-docs/mobile/README.md, "The bridge"). The same on iOS (`AppVersion.swift`).
 */
internal data class AppVersion(val version: String, val build: String) {
  /** As the module's `appVersion` returns it. */
  val fields: Map<String, String>
    get() = mapOf("version" to version, "build" to build)

  /** The reply to the page's `app` message: JSON text, with the platform beside them. */
  fun json(): String = JSONObject(fields + ("platform" to "android")).toString()

  companion object {
    /** This app's. */
    fun of(context: Context): AppVersion {
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      return AppVersion(info.versionName ?: "", info.longVersionCode.toString())
    }
  }
}
