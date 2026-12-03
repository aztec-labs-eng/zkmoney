package money.zk.walletengine

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.os.bundleOf

/**
 * Keeps the app running while it is away and the page's work, or a native proof, runs: a
 * foreground service of type `shortService`, which Android ends after about 3 minutes
 * (docs/mobile/android.md, "Leaving the app"). Used on the main thread only.
 */
class WorkService : Service() {
  /**
   * What the notification says of the payment, as the app describes it, and its steps done.
   * `stalled` is what to say once the app can no longer follow the payment while it is away.
   */
  data class Words(val title: String, val subtitle: String, val done: Int, val total: Int, val stalled: String?)

  companion object {
    private const val CHANNEL = "work"
    private const val NOTIFICATION = 1
    /** How a payment ended while the app was away, apart from the service's own notification. */
    private const val OUTCOME = 2
    private const val OUTCOME_SHOWN_MS = 60 * 1000L
    private const val PREFERENCES = "money.zk.walletengine"
    private const val ASKED_TO_NOTIFY = "askedToNotify"
    /** What Android 14 gives a short service. Before Android 14 the service ends itself then. */
    private const val LIMIT_MS = 3 * 60 * 1000L
    /** iOS's Live Activity's colors, from design-core: blue while it runs, then green, pink or amber once sent, failed or stalled. */
    private const val BLUE = 0xFF2E6DFE.toInt()
    private const val GREEN = 0xFF56E79D.toInt()
    private const val PINK = 0xFFFE708B.toInt()
    private const val AMBER = 0xFFF5A524.toInt()
    /** The bar's length for each step. The zk mark stands halfway through the step that runs. */
    private const val STEP = 100

    /** Whether the app still wants the service, which it may no longer when the service starts. */
    private var wanted = false
    /** The service, once it is in the foreground. */
    private var running: WorkService? = null
    /** Hears that the service's time ran out, or that it could not come to the foreground. */
    var timedOut: () -> Unit = {}
    /** What the app last described of the payment that runs, until it ended. */
    private var words: Words? = null
    /** When the app first described it: the Live Update's chip counts up from then. */
    private var since = 0L
    /** Whether the notification apart from the service's says the payment stalled. */
    private var saidStalled = false

    /** Starts the service. False when Android refused it, as it does for an app in the background. */
    fun start(context: Context): Boolean {
      wanted = true
      Log.i(WORK_TAG, WorkLogCopy.askedForService)
      return try {
        ContextCompat.startForegroundService(context, Intent(context, WorkService::class.java))
        true
      } catch (e: IllegalStateException) {
        wanted = false
        Log.i(WORK_TAG, WorkLogCopy.serviceRefused)
        if (WalletEngineModule.debuggable(context)) Log.w(TAG, WorkLogCopy.serviceRefusedBecause(e.message))
        false
      }
    }

    fun stop() {
      wanted = false
      running?.stopSelf()
    }

    /**
     * Says `next` in the notification from now on, or nothing once it is null. A payment the app no
     * longer describes, with no outcome, takes the notification that said it stalled with it.
     */
    fun describe(context: Context, next: Words?) {
      if (words == null && next != null) since = System.currentTimeMillis()
      words = next
      if (next == null && saidStalled) {
        saidStalled = false
        NotificationManagerCompat.from(context).cancel(OUTCOME)
      }
      val service = running ?: return
      service.getSystemService(NotificationManager::class.java).notify(NOTIFICATION, service.notification())
    }

    /**
     * The payment the app described ended, `sent` or not. While the app is away, a notification says
     * how, `last`, for a minute: the service's own goes with the service.
     */
    fun ended(context: Context, last: Words, sent: Boolean, away: Boolean) {
      words = null
      saidStalled = false
      val notifications = NotificationManagerCompat.from(context)
      // In front, the app says how it ended, and a notification that said it stalled goes.
      if (!away) return notifications.cancel(OUTCOME)
      val (color, progress) = if (sent) GREEN to last.total * STEP else PINK to halfway(last)
      aside(context, last, last.subtitle, color, progress, OUTCOME_SHOWN_MS)
    }

    /**
     * Whether Android shows the payment's notification: the app may post notifications, and the
     * person left its channel on.
     */
    fun canNotify(context: Context): Boolean {
      val notifications = NotificationManagerCompat.from(context)
      return notifications.areNotificationsEnabled() && !channelOff(notifications)
    }

    private fun channelOff(notifications: NotificationManagerCompat) =
      notifications.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE

    /**
     * Asks the person to let the app post notifications while Android still lets the app ask, from
     * Android 13 until they refused twice. Otherwise opens the app's notification settings, or its
     * channel's when only the channel is off, where only the person turns them on or off.
     */
    fun changeNotifying(activity: Activity) {
      val notifications = NotificationManagerCompat.from(activity)
      val allowed = notifications.areNotificationsEnabled()
      if (!allowed && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val preferences = activity.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
        val mayAsk = !preferences.getBoolean(ASKED_TO_NOTIFY, false) ||
          ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.POST_NOTIFICATIONS)
        if (mayAsk) {
          preferences.edit().putBoolean(ASKED_TO_NOTIFY, true).apply()
          ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
          return
        }
      }
      val settings = if (allowed && channelOff(notifications)) {
        Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_CHANNEL_ID, CHANNEL)
      } else {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
      }
      activity.startActivity(settings.putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName))
    }

    /**
     * A notification apart from the service's own, which outlives it: how the payment ended, or that
     * it stalled, with `text` in place of the step and the bar up to `progress`, in `color` from
     * Android 16 and on the icon's circle before it. It goes once opened, or after `shownMs`.
     */
    private fun aside(context: Context, words: Words, text: String, color: Int, progress: Int, shownMs: Long?) {
      val notifications = NotificationManagerCompat.from(context)
      if (!notifications.areNotificationsEnabled()) return
      val notification = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) {
        Notification.Builder(context, channel(context))
          .setSmallIcon(R.drawable.wallet_engine_notification)
          .setLargeIcon(Icon.createWithResource(context, R.drawable.wallet_engine_mark))
          .setColor(color)
          .setContentTitle(words.title)
          .setContentText(text)
          .setStyle(bar(context, words, color, progress))
          .setAutoCancel(true)
          .setContentIntent(opening(context))
          .apply { shownMs?.let { setTimeoutAfter(it) } }
          .build()
      } else {
        NotificationCompat.Builder(context, channel(context))
          .setSmallIcon(R.drawable.wallet_engine_notification)
          .setColor(color)
          .setContentTitle(words.title)
          .setContentText(text)
          .setProgress(words.total * STEP, progress, false)
          .setSilent(true)
          .setAutoCancel(true)
          .setContentIntent(opening(context))
          .apply { shownMs?.let { setTimeoutAfter(it) } }
          .build()
      }
      try {
        notifications.notify(OUTCOME, notification)
      } catch (e: SecurityException) {
        if (WalletEngineModule.debuggable(context)) Log.w(TAG, WorkLogCopy.notificationRefused(e.message))
      }
    }

    /**
     * Asks the person once, the first time a payment runs, to let the app post notifications, so
     * its notification shows while the app is away. From Android 13; Android shows none before.
     */
    fun askToNotify(context: Context, activity: Activity?) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || activity == null) return
      val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
      if (preferences.getBoolean(ASKED_TO_NOTIFY, false)) return
      preferences.edit().putBoolean(ASKED_TO_NOTIFY, true).apply()
      val allowed = ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
        PackageManager.PERMISSION_GRANTED
      if (!allowed) ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
    }

    private fun channel(context: Context): String {
      context.getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(CHANNEL, context.applicationInfo.loadLabel(context.packageManager), NotificationManager.IMPORTANCE_LOW),
      )
      return CHANNEL
    }

    /**
     * iOS's bar on Android 16's progress template: a segment for each of the payment's steps and a
     * point between them, in `color`, with the zk mark at `progress`. Android dims what lies past it.
     */
    @RequiresApi(Build.VERSION_CODES.BAKLAVA)
    private fun bar(context: Context, words: Words, color: Int, progress: Int): Notification.ProgressStyle {
      val steps = words.total.coerceAtLeast(1)
      return Notification.ProgressStyle()
        .setProgressSegments(List(steps) { Notification.ProgressStyle.Segment(STEP).setColor(color) })
        .setProgressPoints(List(steps - 1) { Notification.ProgressStyle.Point((it + 1) * STEP).setColor(color) })
        .setProgress(progress)
        .setProgressTrackerIcon(Icon.createWithResource(context, R.drawable.wallet_engine_mark))
    }

    /** Where the bar stands while the step in `words` runs, or when it stalled or failed there. */
    private fun halfway(words: Words) = words.done * STEP + STEP / 2

    private fun opening(context: Context): PendingIntent? =
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
        PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE)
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
      if (WalletEngineModule.debuggable(this)) Log.w(TAG, WorkLogCopy.notInForeground(e.message))
      timeOut()
      return START_NOT_STICKY
    }
    Log.i(WORK_TAG, WorkLogCopy.serviceRuns)
    if (wanted) running = this else stopSelf()
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int) = timeOut()

  override fun onTimeout(startId: Int, fgsType: Int) = timeOut()

  override fun onDestroy() {
    Log.i(WORK_TAG, WorkLogCopy.serviceStopped)
    limit.removeCallbacksAndMessages(null)
    if (running === this) running = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  /** Android 15 calls both timeouts. */
  private fun timeOut() {
    if (over) return
    over = true
    Log.i(WORK_TAG, WorkLogCopy.timedOut(words != null))
    // Nothing updates the payment's words once the service goes, so they say to open the app.
    words?.let { left ->
      left.stalled?.let {
        aside(this, left, it, AMBER, halfway(left), null)
        saidStalled = true
      }
    }
    stopSelf()
    timedOut()
  }

  /**
   * The notification Android requires, which says the payment's words and steps once the app
   * described them, at once, and from Android 16 as a Live Update in the status bar and on the
   * lock screen. Without words, Android shows it only once the service has run for 10 seconds, from
   * Android 12. From Android 13, an app that may not post notifications has it only in Android's
   * list of running apps.
   */
  private fun notification(): Notification {
    val words = words
    if (words != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) return liveUpdate(words)
    val builder = NotificationCompat.Builder(this, channel(this))
      .setSmallIcon(R.drawable.wallet_engine_notification)
      .setColor(BLUE)
      .setOngoing(true)
      .setSilent(true)
      .setContentIntent(opening(this))
    words ?: return builder.build()
    return builder
      .setContentTitle(words.title)
      .setContentText(words.subtitle)
      .setProgress(words.total * STEP, halfway(words), false)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  /**
   * From Android 16, the payment as a Live Update: in the status bar as a chip that counts up from
   * when the payment began, and on the lock screen, with the zk mark and iOS's bar on Android's
   * progress template. Android promotes only its own templates, so the card stays Android's.
   */
  @RequiresApi(Build.VERSION_CODES.BAKLAVA)
  private fun liveUpdate(words: Words): Notification =
    Notification.Builder(this, channel(this))
      .setSmallIcon(R.drawable.wallet_engine_notification)
      .setLargeIcon(Icon.createWithResource(this, R.drawable.wallet_engine_mark))
      .setColor(BLUE)
      .setContentTitle(words.title)
      .setContentText(words.subtitle)
      .setStyle(bar(this, words, BLUE, halfway(words)))
      .setWhen(since)
      .setShowWhen(true)
      .setUsesChronometer(true)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(opening(this))
      .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      .addExtras(bundleOf(Notification.EXTRA_REQUEST_PROMOTED_ONGOING to true))
      .build()
}
