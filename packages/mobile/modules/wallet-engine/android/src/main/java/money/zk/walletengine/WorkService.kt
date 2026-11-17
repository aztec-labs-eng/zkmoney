package money.zk.walletengine

import android.app.Notification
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
    private const val NOTIFICATION = 1
    /** What Android 14 gives a short service. Before Android 14 the service ends itself then. */
    private const val LIMIT_MS = 3 * 60 * 1000L

    /** Whether the app still wants the service, which it may no longer when the service starts. */
    private var wanted = false
    /** The service, once it is in the foreground. */
    private var running: WorkService? = null
    /** Hears that the service's time ran out, or that it could not come to the foreground. */
    var timedOut: () -> Unit = {}
    /** The armed leave notice, which the service shows in place of its own notification. */
    var notice: () -> Notification? = { null }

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
  /** Whether the service's notification is the leave notice, which outlives a timeout. */
  private var showsNotice = false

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
    // The app posted an armed notice as it left, so the service takes over the one showing.
    val armed = notice()
    try {
      if (armed != null) {
        ServiceCompat.startForeground(this, LeaveNotice.ID, armed, type)
      } else {
        ServiceCompat.startForeground(this, NOTIFICATION, notification(), type)
      }
    } catch (e: Exception) {
      if (WalletEngineModule.debuggable(this)) Log.w(TAG, "the work service could not come to the foreground: ${e.message}")
      timeOut()
      return START_NOT_STICKY
    }
    showsNotice = armed != null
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

  /** Android 15 calls both timeouts. The leave notice stays up, as iOS's does once its time runs out. */
  private fun timeOut() {
    if (over) return
    over = true
    if (showsNotice) ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
    stopSelf()
    timedOut()
  }

  /**
   * The notification Android requires, with no words yet. From Android 12, Android shows it only
   * once the service has run for 10 seconds.
   */
  private fun notification(): Notification =
    NotificationCompat.Builder(this, LeaveNotice.channel(this))
      .setSmallIcon(applicationInfo.icon)
      .setOngoing(true)
      .setSilent(true)
      .setContentIntent(LeaveNotice.opening(this))
      .build()
}
