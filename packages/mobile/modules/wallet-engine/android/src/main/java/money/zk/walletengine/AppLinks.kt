package money.zk.walletengine

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import expo.modules.core.interfaces.ReactActivityLifecycleListener

/**
 * The app links Android opens the app with (internal-docs/mobile/android.md, "Links"). Nothing here logs a
 * link or an intent, whose text includes the link. Used on the main thread only.
 */
internal object AppLinks {
  val inbox = LinkInbox(SystemClock::elapsedRealtime)

  /**
   * Holds the link `intent` opens the app with, when it is one the app keeps, and takes it out of
   * the intent, so nothing else reads it: React Native's `Linking` reads the intent after this.
   * `restored`: the activity was made again, as after Android ended the app's process, with the
   * intent it first started with.
   */
  fun receive(intent: Intent?, restored: Boolean): Boolean {
    if (intent?.action != Intent.ACTION_VIEW) return false
    val uri = intent.data ?: return false
    intent.setData(null)
    // Android opens a task from Recents with the intent that first started it.
    if (restored || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return false
    return inbox.receive(uri.scheme, uri.host, uri.toString())
  }

  /**
   * Opens `url` in the phone's browser, where the web wallet takes it. A plain view intent would
   * open a verified app link in this app again, so the intent names the default browser. With no
   * default browser, it asks Android for a browser alone.
   */
  fun openInBrowser(context: Context, url: String) {
    val view = Intent(Intent.ACTION_VIEW, Uri.parse(url))
      .addCategory(Intent.CATEGORY_BROWSABLE)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    // A web page with no host, which only an app that opens every https link handles.
    val web = Intent(Intent.ACTION_VIEW, Uri.parse("https://")).addCategory(Intent.CATEGORY_BROWSABLE)
    val pm = context.packageManager
    val browsers = pm.queryIntentActivities(web, PackageManager.MATCH_DEFAULT_ONLY)
      .map { it.activityInfo.packageName }
    // With no default, Android resolves to its chooser, which handles no web page itself.
    val default = pm.resolveActivity(web, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
    if (default in browsers) {
      view.setPackage(default)
    } else {
      view.selector = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER)
    }
    try {
      context.startActivity(view)
    } catch (_: ActivityNotFoundException) {
      // A phone with no browser keeps the link nowhere.
    }
  }
}

/**
 * Holds the alert of the background check that the person tapped, until JavaScript takes it. Any app
 * can start this one with the extra, which only opens an entry the account already lists. Used on
 * the main thread only.
 */
internal object AlertInbox {
  const val ENTRY = "money.zk.walletengine.ENTRY"

  private var entry: String? = null
  var onAlert: (() -> Unit)? = null

  fun receive(intent: Intent?, restored: Boolean) {
    val id = intent?.getStringExtra(ENTRY) ?: return
    intent.removeExtra(ENTRY)
    if (restored || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
    entry = id
    onAlert?.invoke()
  }

  fun take(): String? = entry.also { entry = null }
}

/**
 * Hears the alerts and the app links Android opens the app with: a cold start's in the activity's intent, and a
 * running app's in `onNewIntent`, as `MainActivity` is `singleTask`. The counterpart of
 * `UniversalLinkSubscriber` in `ios/UniversalLinks.swift`. A URL on any other scheme is not one
 * the app's intent filters name.
 */
internal class AppLinkListener : ReactActivityLifecycleListener {
  override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
    val restored = savedInstanceState != null
    AlertInbox.receive(activity.intent, restored)
    AppLinks.receive(activity.intent, restored)
  }

  override fun onNewIntent(intent: Intent?): Boolean {
    AlertInbox.receive(intent, restored = false)
    return AppLinks.receive(intent, restored = false)
  }
}
