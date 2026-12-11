package money.zk.walletengine

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.net.Uri
import android.os.Process
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.io.File
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

/*
 * TEST ONLY (branch test/android-background-sync, never merged). Answers one question: can a
 * WorkManager job, in a process Android started with no activity, run the wallet page in a web view
 * with no window, open the account and sync it, and how long does that take next to a sync with the
 * app open?
 *
 * Each time the app leaves the screen, it schedules the job a minute later. While the app stays
 * away, each run schedules the next, so a run starts at most every 5 minutes. The job skips when the
 * app's own page is still open in the process, so it measures the case where Android ended the
 * process. Both the foreground page and the job log the same steps under SYNC_TAG:
 *
 *   adb logcat -s WalletEngineSync:I
 *
 * Once the account opens, the job reads the bell's list. It posts each unread entry newer than the
 * moment the app left the screen as an Android notification (`ActivityNotice`), once across runs. After its first
 * complete balance, it keeps the page open 2 minutes more, so a transfer sent while it runs lands.
 *
 * The account opens from a copy of the kept record that needs no fingerprint (`BackgroundRecord`),
 * which stands in for keys readable after the first unlock. Never ship it.
 *
 * The job has a second mode, with no page: TransferCheck.kt.
 */

internal const val SYNC_TAG = "WalletEngineSync"

/** Schedules the job and holds the page it runs, so the app's own page can end it. */
internal object BackgroundSync {
  private const val WORK = "zkm-background-sync-test"
  private const val DELAY_SECONDS = 60L
  /** The longest a run waits: JobScheduler stops a job after 10 minutes. */
  const val LIMIT_MS = 9 * 60_000L
  /** How long the page stays open after its first complete balance, for a transfer sent meanwhile. */
  const val LINGER_MS = 2 * 60_000L
  /**
   * How often a run starts while the app stays away. Each run schedules the next itself, as
   * WorkManager repeats a periodic job at most every 15 minutes.
   */
  private const val REPEAT_MS = 5 * 60_000L
  /** When the app last left the screen, in ms since 1970: the bell's entries before it were seen. */
  private const val LEFT_AT = "backgroundSyncTest.leftAt"

  /** The job's page while it runs. */
  var current: HeadlessPage? = null

  /** The bell's entries a run posted since the app last left the screen, so the next run skips them. */
  private const val POSTED = "backgroundSyncTest.posted"

  fun leftAt(context: Context): Long = walletPreferences(context).getLong(LEFT_AT, Long.MAX_VALUE)

  fun posted(context: Context): Set<String> =
    walletPreferences(context).getStringSet(POSTED, null)?.toSet() ?: emptySet()

  fun savePosted(context: Context, ids: Set<String>) {
    walletPreferences(context).edit().putStringSet(POSTED, ids).apply()
  }

  /** The app left the screen: the first run starts a minute later. */
  fun schedule(context: Context) {
    walletPreferences(context).edit()
      .putLong(LEFT_AT, System.currentTimeMillis())
      .remove(POSTED)
      .apply()
    enqueue(context, DELAY_SECONDS * 1000, ExistingWorkPolicy.REPLACE)
  }

  /** A run that took `ranMs` ended with the app still away: the next starts 5 minutes after it began. */
  fun scheduleNext(context: Context, ranMs: Long) {
    // APPEND waits for the running job to end. REPLACE would cancel it.
    enqueue(context, maxOf(0L, REPEAT_MS - ranMs), ExistingWorkPolicy.APPEND_OR_REPLACE)
  }

  private fun enqueue(context: Context, delayMs: Long, policy: ExistingWorkPolicy) {
    val request = OneTimeWorkRequestBuilder<BackgroundSyncWorker>()
      .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
      .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
      .build()
    WorkManager.getInstance(context).enqueueUniqueWork(WORK, policy, request)
    Log.i(SYNC_TAG, "[background] job scheduled in ${delayMs / 1000}s")
  }

  /** Ends the job's page before the app opens its own on the same data. */
  fun stop() {
    current?.destroy()
    current = null
  }
}

internal class BackgroundSyncWorker(context: Context, params: WorkerParameters) :
  CoroutineWorker(context, params) {
  override suspend fun doWork(): Result = withContext(Dispatchers.Main) {
    val app = applicationContext
    val processAge = SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime()
    if (WalletEngineModule.hostRunning()) {
      Log.i(SYNC_TAG, "[background] skipped: the app's page is still open (process up ${processAge} ms)")
      return@withContext Result.success()
    }
    if (TransferCheck.selected()) {
      val started = SystemClock.elapsedRealtime()
      TransferCheck.run(app, processAge)
      if (appAway()) BackgroundSync.scheduleNext(app, SystemClock.elapsedRealtime() - started)
      return@withContext Result.success()
    }
    val record = BackgroundRecord.read(app) ?: run {
      Log.i(SYNC_TAG, "[background] skipped: no record; open the account with a fingerprint first")
      return@withContext Result.success()
    }
    val started = SystemClock.elapsedRealtime()
    val timer = SyncTimer("background")
    timer.log("job started, process up $processAge ms")
    val page = HeadlessPage(app, timer)
    BackgroundSync.current = page
    val outcome = try {
      withTimeoutOrNull(BackgroundSync.LIMIT_MS) {
        if (!until(page) { page.entered }) return@withTimeoutOrNull "stopped before the page loaded"
        val reply = page.request("reopen", record)
        if (!WalletEngineModule.accepted(reply)) return@withTimeoutOrNull "reopen refused"
        notifyNewEntries(app, page, timer)
        if (!until(page) { timer.complete }) return@withTimeoutOrNull "stopped before the balance completed"
        // A transfer sent while the job runs lands after the first complete balance.
        val lingerEnd = SystemClock.elapsedRealtime() + BackgroundSync.LINGER_MS
        if (!until(page) { SystemClock.elapsedRealtime() >= lingerEnd }) return@withTimeoutOrNull "stopped while waiting for transfers"
        "sync done"
      } ?: "timed out"
    } catch (e: Exception) {
      "failed: ${e.message}"
    } finally {
      BackgroundSync.stop()
    }
    timer.log(outcome)
    if (appAway()) BackgroundSync.scheduleNext(app, SystemClock.elapsedRealtime() - started)
    Result.success()
  }

  /**
   * Subscribes to the bell's list, and posts each unread entry newer than the moment the app last
   * left the screen as an Android notification, once across runs.
   */
  private suspend fun notifyNewEntries(app: Context, page: HeadlessPage, timer: SyncTimer) {
    val since = BackgroundSync.leftAt(app)
    val posted = BackgroundSync.posted(app).toMutableSet()
    page.onNotifications = { items ->
      for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        val id = item.optString("id")
        val fresh = !item.optBoolean("read") && !item.optBoolean("pending") && item.optLong("ts") > since
        if (!fresh || !posted.add(id)) continue
        BackgroundSync.savePosted(app, posted)
        val shown = ActivityNotice.post(app, id, item.optString("title"), item.optString("description"), item.optLong("ts"))
        timer.log(if (shown) "notification posted" else "notification not shown: the app's notifications are off")
      }
    }
    val params = JSONObject().put("id", HeadlessPage.NOTIFICATIONS).put("store", "notifications")
    page.request("storeSubscribe", params.toString())
    timer.log("subscribed to the bell's list")
  }

  /** Waits for `done`, and gives up when the page's process ended or the app came to the front. */
  private suspend fun until(page: HeadlessPage, done: () -> Boolean): Boolean {
    while (!done()) {
      if (page.gone || !appAway()) return false
      delay(250)
    }
    return true
  }
}

/** Logs when a page reaches each step of opening and syncing, in ms since it started loading. */
internal class SyncTimer(private val run: String, private val tag: String = SYNC_TAG) {
  private val start = SystemClock.elapsedRealtime()
  private var opened = 0L
  private val seen = mutableSetOf<String>()
  /** The page posted a balance with every deposit the chain holds. */
  var complete = false
    private set

  /** The app asked the page to open the account. */
  fun opening() {
    opened = SystemClock.elapsedRealtime()
    log("account asked")
  }

  /** Reads a state the page posted. Logs step names only, never amounts or names. */
  fun state(text: String) {
    val state = runCatching { JSONObject(text) }.getOrNull() ?: return
    once("page entered")
    when (state.optString("wallet")) {
      "ready" -> once("wallet ready")
      "failed" -> once("wallet failed: ${state.optJSONObject("failure")?.optString("code")}")
    }
    val account = state.optJSONObject("account") ?: return
    once("account opened")
    val balance = account.optJSONObject("balance") ?: return
    once("first balance")
    if (balance.optBoolean("complete")) {
      once("balance complete")
      complete = true
    }
  }

  fun log(step: String) {
    val now = SystemClock.elapsedRealtime()
    val since = if (opened > 0) " (+${now - opened} ms after account asked)" else ""
    Log.i(tag, "[$run] $step at ${now - start} ms$since")
  }

  private fun once(step: String) {
    if (seen.add(step)) log(step)
  }
}

/**
 * The wallet page in a web view made from the application's context, in no window. It answers
 * only what a sync needs: the state, the store key and the app's version. Used on the main thread.
 */
@SuppressLint("SetJavaScriptEnabled")
internal class HeadlessPage(private val app: Context, private val timer: SyncTimer) {
  private val page = EnginePage(app.assets)
  private val storeKey = StoreKey(app)
  private val replies = mutableMapOf<String, CompletableDeferred<String>>()
  /** Hears the bell's entries each time the `notifications` Store changes. */
  var onNotifications: (JSONArray) -> Unit = {}
  /** The page posted its first state, so it takes requests. */
  var entered = false
    private set
  /** The page's process ended, or the page was destroyed. */
  var gone = false
    private set

  private val web: WebView = WebView(app).apply {
    settings.javaScriptEnabled = true
    settings.domStorageEnabled = true
    settings.allowFileAccess = false
    settings.allowContentAccess = false
    webViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
        page.response(request.url)

      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
        !EnginePage.isOwn(request.url)

      override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        timer.log("page process gone")
        gone = true
        return true
      }
    }
    webChromeClient = object : WebChromeClient() {
      override fun onConsoleMessage(message: ConsoleMessage): Boolean {
        if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
          Log.w(SYNC_TAG, "[background page] ${message.message()} (${message.sourceId()}:${message.lineNumber()})")
        }
        return true
      }
    }
    val origin = setOf(EnginePage.ORIGIN)
    WebViewCompat.addWebMessageListener(this, EngineHost.CHANNEL, origin, this@HeadlessPage::hear)
    WebViewCompat.addDocumentStartJavaScript(this, EngineHost.handlers(prover = false, streams = false), origin)
    loadUrl(EnginePage.START)
  }

  suspend fun request(method: String, params: String): String {
    val id = UUID.randomUUID().toString()
    val reply = CompletableDeferred<String>()
    replies[id] = reply
    try {
      web.evaluateJavascript(EngineHost.call(id, method, params)) { sent ->
        if (sent != "true") reply.completeExceptionally(notLoaded())
      }
      return reply.await()
    } finally {
      replies.remove(id)
    }
  }

  private var destroyed = false

  fun destroy() {
    if (destroyed) return
    destroyed = true
    gone = true
    for (reply in replies.values) reply.completeExceptionally(notLoaded())
    web.destroy()
  }

  private fun hear(
    view: WebView,
    message: WebMessageCompat,
    origin: Uri,
    isMainFrame: Boolean,
    reply: JavaScriptReplyProxy,
  ) {
    if (view !== web || !isMainFrame || !EnginePage.isOwn(origin)) return
    val body = message.data?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return
    if (body.has("reply")) {
      val waiting = replies[body.optString("reply")] ?: return
      if (body.has("error")) waiting.completeExceptionally(EngineException("WalletEngineReply", body.optString("error")))
      else waiting.complete(body.optString("value"))
      return
    }
    val sent = body.optJSONObject("body")
    val text = sent?.opt("body") as? String
    val answer = JSONObject().put("id", body.optInt("id"))
    val result: Result<Any?> = when {
      body.optString("name") != EngineHost.BRIDGE -> Result.failure(Exception("unknown sender"))
      else -> when (sent?.optString("kind")) {
        "state" -> {
          entered = true
          if (text != null) timer.state(text)
          Result.success(null)
        }
        "storeKey" -> runCatching { storeKey.read() }
        "app" -> runCatching { AppVersion.of(app).json() }
        "stores" -> {
          val items = text?.let { runCatching { JSONObject(it) }.getOrNull() }
            ?.optJSONObject(NOTIFICATIONS)?.optJSONArray("items")
          if (items != null) onNotifications(items)
          Result.success(null)
        }
        // Held work, the kept record and the transfer-check bundle are the foreground's.
        "work", "keepAccount", "transferCheckBundle" -> Result.success(null)
        else -> Result.failure(Exception("not in a background sync"))
      }
    }
    result
      .onSuccess { answer.put("value", it ?: JSONObject.NULL) }
      .onFailure { answer.put("error", it.message ?: it.toString()) }
    reply.postMessage(answer.toString())
  }

  private fun notLoaded() = EngineException("WalletEngineReply", "the background page is gone")

  companion object {
    /** The job's subscription id for the `notifications` Store. */
    const val NOTIFICATIONS = "background-notifications"
  }
}

/**
 * Posts a bell entry as an Android notification, on a channel of its own that alerts. The lock
 * screen shows only "New activity" unless the person lets it show private content.
 */
internal object ActivityNotice {
  private const val CHANNEL = "zkm-activity-test"

  /** False when the person has not turned the app's notifications on. */
  @SuppressLint("MissingPermission")
  fun post(context: Context, id: String, title: String, text: String, ts: Long): Boolean {
    val notifications = NotificationManagerCompat.from(context)
    if (!notifications.areNotificationsEnabled()) return false
    notifications.createNotificationChannel(
      NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_DEFAULT)
        .setName("Activity")
        .build(),
    )
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE)
    }
    val hidden = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.wallet_engine_notification)
      .setContentTitle(context.applicationInfo.loadLabel(context.packageManager))
      .setContentText("New activity")
      .build()
    val notification = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.wallet_engine_notification)
      .setContentTitle(title)
      .setContentText(text)
      .setWhen(ts)
      .setShowWhen(true)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(hidden)
      .setContentIntent(open)
      .setAutoCancel(true)
      .build()
    notifications.notify(id, 0, notification)
    return true
  }
}

/**
 * A copy of the kept account's record under a Keystore key with no fingerprint check, so the job
 * opens the account while the phone is locked. The foreground saves it each time the account
 * opens, and deletes it at sign-out. Test only: the real record needs a fingerprint.
 */
internal object BackgroundRecord {
  private const val KEY = "zkm-background-record-test"
  private const val FILE = "background-record-test"
  private const val IV_BYTES = 12

  fun save(context: Context, record: String) {
    runCatching {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
      file(context).writeBytes(cipher.iv + cipher.doFinal(record.toByteArray()))
    }.onFailure { Log.w(SYNC_TAG, "[foreground] could not save the background record: ${it.message}") }
  }

  fun read(context: Context): String? = runCatching {
    val sealed = file(context).takeIf { it.exists() }?.readBytes() ?: return null
    val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
      init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, IV_BYTES))
    }
    String(cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES))
  }.getOrNull()

  fun delete(context: Context) {
    file(context).delete()
  }

  private fun file(context: Context) = File(context.noBackupFilesDir, FILE)

  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(KEY, null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
      init(
        KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .build(),
      )
    }.generateKey()
  }
}
