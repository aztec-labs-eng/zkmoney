package money.zk.walletengine

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Keeps the app running while it is away and the page's work, or a native proof, runs: a
 * foreground service of type `shortService`, which Android ends after about 3 minutes
 * (docs/mobile/android.md, "Leaving the app"). Used on the main thread only.
 */
class WorkService : Service() {
  companion object {
    private const val CHANNEL = "work"
    private const val NOTIFICATION = 1
    /** What Android 14 gives a short service. Before Android 14 the service ends itself then. */
    private const val LIMIT_MS = 3 * 60 * 1000L

    /** Whether the app still wants the service, which it may no longer when the service starts. */
    private var wanted = false
    /** The service, once it is in the foreground. */
    private var running: WorkService? = null
    /** Hears that the service's time ran out, or that it could not come to the foreground. */
    var timedOut: () -> Unit = {}

    /** Starts the service. False when Android refused it, as it does for an app in the background. */
    fun start(context: Context): Boolean {
      wanted = true
      return try {
        ContextCompat.startForegroundService(context, Intent(context, WorkService::class.java))
        true
      } catch (e: IllegalStateException) {
        wanted = false
        if (WalletEngineModule.debuggable(context)) Log.w(TAG, "Android refused the work service: ${e.message}")
        false
      }
    }

    fun stop() {
      wanted = false
      running?.stopSelf()
    }
  }

  private val limit = Handler(Looper.getMainLooper())
  private var over = false

  override fun onCreate() {
    super.onCreate()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) limit.postDelayed(::timeOut, LIMIT_MS)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // Android ends an app that starts a service this way and never brings it to the foreground,
    // so the service comes to the foreground even when the app no longer wants it.
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE
    } else {
      0
    }
    try {
      ServiceCompat.startForeground(this, NOTIFICATION, notification(), type)
    } catch (e: Exception) {
      if (WalletEngineModule.debuggable(this)) Log.w(TAG, "the work service could not come to the foreground: ${e.message}")
      timeOut()
      return START_NOT_STICKY
    }
    if (wanted) running = this else stopSelf()
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int) = timeOut()

  override fun onTimeout(startId: Int, fgsType: Int) = timeOut()

  override fun onDestroy() {
    limit.removeCallbacksAndMessages(null)
    if (running === this) running = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  /** Android 15 calls both timeouts. */
  private fun timeOut() {
    if (over) return
    over = true
    stopSelf()
    timedOut()
  }

  /**
   * The notification Android requires, with no words yet. From Android 12, Android shows it only
   * once the service has run for 10 seconds. From Android 13, an app that may not post
   * notifications has it only in Android's list of running apps.
   */
  private fun notification(): Notification {
    getSystemService(NotificationManager::class.java).createNotificationChannel(
      NotificationChannel(CHANNEL, applicationInfo.loadLabel(packageManager), NotificationManager.IMPORTANCE_LOW),
    )
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
    }
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(applicationInfo.icon)
      .setOngoing(true)
      .setSilent(true)
      .setContentIntent(open)
      .build()
  }
}
