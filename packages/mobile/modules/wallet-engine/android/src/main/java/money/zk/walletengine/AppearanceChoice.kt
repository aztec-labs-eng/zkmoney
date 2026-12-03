package money.zk.walletengine

import android.app.UiModeManager
import android.content.Context
import android.os.Build
import androidx.appcompat.app.AppCompatDelegate
import org.json.JSONObject

/**
 * The look the app's Settings picked, its theme and its page's background, kept on the phone beside
 * the remembered account (docs/mobile/README.md, "Settings"). The app writes it as JSON and reads it at
 * once, on its first frame. A launch takes its theme before the activity draws ([LaunchScreen]), so an
 * app forced light or dark opens in it.
 */
internal object AppearanceChoice {
  /** A theme the choice forces in place of the phone's. */
  enum class Theme { LIGHT, DARK }

  private const val FILE = "money.zk.walletengine"
  private const val KEY = "appearance"

  /** The choice the app last wrote, as JSON, or null. */
  fun read(context: Context): String? = prefs(context).getString(KEY, null)

  /** Keeps `json`, the app's choice. False, keeping nothing, when it is not a JSON object. */
  fun write(context: Context, json: String): Boolean {
    if (runCatching { JSONObject(json) }.isFailure) return false
    prefs(context).edit().putString(KEY, json).apply()
    return true
  }

  /** The theme `json` forces, or null when it follows the phone, as "system" and anything unreadable do. */
  fun theme(json: String?): Theme? =
    when (json?.let { runCatching { JSONObject(it).opt("theme") }.getOrNull() }) {
      "light" -> Theme.LIGHT
      "dark" -> Theme.DARK
      else -> null
    }

  /**
   * Opens the app's activities in the theme `json` forces, through AppCompat, as React Native's
   * `Appearance.setColorScheme` does once the app runs. From Android 12 the system's splash screen
   * also takes it, from the next launch on.
   */
  fun apply(context: Context, json: String?) {
    val theme = theme(json)
    AppCompatDelegate.setDefaultNightMode(
      when (theme) {
        Theme.LIGHT -> AppCompatDelegate.MODE_NIGHT_NO
        Theme.DARK -> AppCompatDelegate.MODE_NIGHT_YES
        null -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
      },
    )
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      context.getSystemService(UiModeManager::class.java)?.setApplicationNightMode(
        when (theme) {
          Theme.LIGHT -> UiModeManager.MODE_NIGHT_NO
          Theme.DARK -> UiModeManager.MODE_NIGHT_YES
          null -> UiModeManager.MODE_NIGHT_AUTO
        },
      )
    }
  }

  private fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
}
