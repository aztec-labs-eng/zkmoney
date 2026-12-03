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
   * `stalled` is what to say once the app can no longer follow the payment while it is away, and
   * `waiting` that its first step waits on the network or the passkey before its work starts.
   */
  data class Words(
    val title: String,
    val subtitle: String,
    val done: Int,
    val total: Int,
    val stalled: String?,
    val bar: BarPlan = BarPlan(listOf(0), emptyList(), 0, 0),
    val waiting: Boolean = false,
  )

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
    private const val CREEP_MS = 1000L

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
    /** The payment's bar, as the app first described it, until it ended. */
    private var bar: WorkBar? = null
    private val ticks = Handler(Looper.getMainLooper())
    private val creep: Runnable = object : Runnable {
      override fun run() {
        val bar = bar ?: return
        bar.creep(appAway())
        refresh()
        ticks.postDelayed(this, CREEP_MS)
      }
    }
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
      // A refresh before Android destroys the service would post its notification again, past the
      // service, where nothing removes it.
      running?.let { running = null; it.stopSelf() }
    }

    /**
     * Says `next` in the notification from now on, or nothing once it is null. A payment the app no
     * longer describes, with no outcome, takes the notification that said it stalled with it.
     */
    fun describe(context: Context, next: Words?) {
      if (words == null && next != null) {
        since = System.currentTimeMillis()
        bar = WorkBar(next.bar)
        ticks.removeCallbacks(creep)
        ticks.postDelayed(creep, CREEP_MS)
      }
      words = next
      if (next != null) {
        bar?.show(next.done, next.waiting)
      } else {
        forget()
        if (saidStalled) {
          saidStalled = false
          NotificationManagerCompat.from(context).cancel(OUTCOME)
        }
      }
      refresh()
    }

    /** The native prover took one more of the proof's steps: the bar moves ahead of its creep. */
    fun provedPart() {
      bar?.provedPart() ?: return
      refresh()
    }

    private fun refresh() {
      val service = running ?: return
      service.getSystemService(NotificationManager::class.java).notify(NOTIFICATION, service.notification())
    }

    private fun forget() {
      bar = null
      ticks.removeCallbacks(creep)
    }

    /**
     * The payment the app described ended, `sent` or not. While the app is away, a notification says
     * how, `last`, for a minute: the service's own goes with the service.
     */
    fun ended(context: Context, last: Words, sent: Boolean, away: Boolean) {
      val ending = barOf(last)
      words = null
      forget()
      saidStalled = false
      val notifications = NotificationManagerCompat.from(context)
      // In front, the app says how it ended, and a notification that said it stalled goes.
      if (!away) return notifications.cancel(OUTCOME)
      if (sent) ending.fill()
      aside(context, last, last.subtitle, if (sent) GREEN else PINK, ending, OUTCOME_SHOWN_MS)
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
     * it stalled, with `text` in place of the step and `bar` where it stood, in `color` from
     * Android 16 and on the icon's circle before it. It goes once opened, or after `shownMs`.
     */
    private fun aside(context: Context, words: Words, text: String, color: Int, bar: WorkBar, shownMs: Long?) {
      val notifications = NotificationManagerCompat.from(context)
      if (!notifications.areNotificationsEnabled()) return
      val notification = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) {
        Notification.Builder(context, channel(context))
          .setSmallIcon(R.drawable.wallet_engine_notification)
          .setColor(color)
          .setContentTitle(words.title)
          .setContentText(text)
          .setStyle(style(bar, color))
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
          .setProgress(bar.length, bar.progress, false)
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

    /** Whether this process made the channel, which the bar's refresh each second needs only once. */
    private var channelMade = false

    private fun channel(context: Context): String {
      if (channelMade) return CHANNEL
      context.getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(CHANNEL, context.applicationInfo.loadLabel(context.packageManager), NotificationManager.IMPORTANCE_LOW),
      )
      channelMade = true
      return CHANNEL
    }

    /**
     * The bar on Android 16's progress template: one plain segment in `color`, filled to where `bar`
     * stands, with no points between steps and no mark on it.
     */
    @RequiresApi(Build.VERSION_CODES.BAKLAVA)
    private fun style(bar: WorkBar, color: Int): Notification.ProgressStyle =
      Notification.ProgressStyle()
        .setProgressSegments(listOf(Notification.ProgressStyle.Segment(bar.length.coerceAtLeast(1)).setColor(color)))
        .setProgress(bar.progress)

    /** The payment's bar, or one at the start of the step `words` names when none runs. */
    private fun barOf(words: Words) = bar ?: WorkBar(words.bar).apply { show(words.done, words.waiting) }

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
        aside(this, left, it, AMBER, barOf(left), null)
        saidStalled = true
      }
    }
    if (running === this) running = null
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
    val bar = barOf(words)
    return builder
      .setContentTitle(words.title)
      .setContentText(words.subtitle)
      .setProgress(bar.length, bar.progress, false)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  /**
   * From Android 16, the payment as a Live Update: in the status bar as a chip that counts up from
   * when the payment began, and on the lock screen, with a plain bar on Android's progress
   * template. Android promotes only its own templates, so the card stays Android's.
   */
  @RequiresApi(Build.VERSION_CODES.BAKLAVA)
  private fun liveUpdate(words: Words): Notification =
    Notification.Builder(this, channel(this))
      .setSmallIcon(R.drawable.wallet_engine_notification)
      .setColor(BLUE)
      .setContentTitle(words.title)
      .setContentText(words.subtitle)
      .setStyle(style(barOf(words), BLUE))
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
