package money.zk.walletengine

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * The notification the app posts when it leaves the foreground while the page proves a transaction
 * that leaving would pause (docs/mobile/android.md, "Leaving the app"). The app's JavaScript arms
 * it, with its words, while the page's operation reads `keep`, and disarms it once leaving loses
 * nothing. While the work service runs, the notice is its notification. Used on the main thread only.
 */
internal class LeaveNotice(private val context: Context) : AppLifecycle.Notice {
  companion object {
    /** The app's one channel, which the work service posts on too. */
    private const val CHANNEL = "leave-notice"
    const val ID = 2
    private const val PREFERENCES = "money.zk.walletengine"
    private const val ASKED = "askedToNotify"

    /** The app's one channel, named for the app until it has words of its own. */
    fun channel(context: Context): String {
      val name = context.applicationInfo.loadLabel(context.packageManager)
      context.getSystemService(NotificationManager::class.java)
        .createNotificationChannel(NotificationChannel(CHANNEL, name, NotificationManager.IMPORTANCE_DEFAULT))
      return CHANNEL
    }

    /** Opens the app's launch activity, with no extras. */
    fun opening(context: Context): PendingIntent? =
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
        PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE)
      }
  }

  private var words: Pair<String, String>? = null

  fun arm(title: String, body: String, activity: Activity?) {
    words = title to body
    askToNotify(activity)
  }

  override fun disarm() {
    words = null
    withdraw()
  }

  /** The app left the foreground: an armed notice goes out at once. */
  override fun appLeft() {
    val notification = notification() ?: return
    if (allowed()) NotificationManagerCompat.from(context).notify(ID, notification)
  }

  /** The app returned, or the page's work ended: a notice already out says nothing true now. */
  override fun withdraw() {
    NotificationManagerCompat.from(context).cancel(ID)
  }

  /** The armed notice, which the work service shows in place of its own. */
  fun notification(): Notification? {
    val (title, body) = words ?: return null
    return NotificationCompat.Builder(context, channel(context))
      .setSmallIcon(context.applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(body)
      .setSilent(true)
      .setContentIntent(opening(context))
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  private fun allowed(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
      PackageManager.PERMISSION_GRANTED

  /**
   * Android asks the person once, the first time a transaction could need the notice, as iOS does.
   * When to ask is open for a product decision on both.
   */
  private fun askToNotify(activity: Activity?) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || activity == null) return
    val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    if (preferences.getBoolean(ASKED, false)) return
    preferences.edit().putBoolean(ASKED, true).apply()
    if (allowed()) return
    ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
  }
}
