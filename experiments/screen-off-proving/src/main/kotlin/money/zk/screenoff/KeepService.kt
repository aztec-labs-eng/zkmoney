package money.zk.screenoff

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder

/** The wallet's WorkService cut down: a short service, which Android ends after about 3 minutes. */
class KeepService : Service() {
  companion object {
    fun start(context: Context) {
      try {
        context.startForegroundService(Intent(context, KeepService::class.java))
      } catch (e: IllegalStateException) {
        Probe.write(context, "service refused: ${e.message}")
      }
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, KeepService::class.java))
    }
  }

  private var over = false

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val notifications = getSystemService(NotificationManager::class.java)
    notifications.createNotificationChannel(NotificationChannel("keep", "Probe", NotificationManager.IMPORTANCE_LOW))
    val notification = Notification.Builder(this, "keep")
      .setSmallIcon(android.R.drawable.stat_notify_sync)
      .setContentTitle("Probe running")
      .build()
    try {
      startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE)
      Probe.write(this, "service runs")
    } catch (e: Exception) {
      Probe.write(this, "service not in foreground: ${e.message}")
      stopSelf()
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int) = timeOut()

  /** Android 15 and later call both timeouts. */
  override fun onTimeout(startId: Int, fgsType: Int) = timeOut()

  override fun onDestroy() {
    Probe.write(this, "service stopped")
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun timeOut() {
    if (over) return
    over = true
    Probe.write(this, "service timed out")
    stopSelf()
  }
}
