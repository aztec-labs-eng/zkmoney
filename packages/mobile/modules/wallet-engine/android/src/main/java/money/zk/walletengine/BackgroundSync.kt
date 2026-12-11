package money.zk.walletengine

import android.annotation.SuppressLint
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
import org.json.JSONObject

/*
 * TEST ONLY (branch test/android-background-sync, never merged). Answers one question: can a
 * WorkManager job, in a process Android started with no activity, run the wallet page in a web view
 * with no window, open the account and sync it, and how long does that take next to a sync with the
 * app open?
 *
 * Each time the app leaves the screen, it schedules the job a minute later. The job skips when the
 * app's own page is still open in the process, so it measures the case where Android ended the
 * process. Both the foreground page and the job log the same steps under SYNC_TAG:
 *
 *   adb logcat -s WalletEngineSync:I
 *
 * The account opens from a copy of the kept record that needs no fingerprint (`BackgroundRecord`),
 * which stands in for keys readable after the first unlock. Never ship it.
 */

internal const val SYNC_TAG = "WalletEngineSync"

/** Schedules the job and holds the page it runs, so the app's own page can end it. */
internal object BackgroundSync {
  private const val WORK = "zkm-background-sync-test"
  private const val DELAY_SECONDS = 60L
  /** The longest a run waits: JobScheduler stops a job after 10 minutes. */
  const val LIMIT_MS = 9 * 60_000L

  /** The job's page while it runs. */
  var current: HeadlessPage? = null

  fun schedule(context: Context) {
    val request = OneTimeWorkRequestBuilder<BackgroundSyncWorker>()
      .setInitialDelay(DELAY_SECONDS, TimeUnit.SECONDS)
      .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
      .build()
    WorkManager.getInstance(context).enqueueUniqueWork(WORK, ExistingWorkPolicy.REPLACE, request)
    Log.i(SYNC_TAG, "[background] job scheduled in ${DELAY_SECONDS}s")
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
    val record = BackgroundRecord.read(app) ?: run {
      Log.i(SYNC_TAG, "[background] skipped: no record; open the account with a fingerprint first")
      return@withContext Result.success()
    }
    val timer = SyncTimer("background")
    timer.log("job started, process up $processAge ms")
    val page = HeadlessPage(app, timer)
    BackgroundSync.current = page
    val outcome = try {
      withTimeoutOrNull(BackgroundSync.LIMIT_MS) {
        if (!until(page) { page.entered }) return@withTimeoutOrNull "stopped before the page loaded"
        val reply = page.request("reopen", record)
        if (!WalletEngineModule.accepted(reply)) return@withTimeoutOrNull "reopen refused"
        if (!until(page) { timer.complete }) return@withTimeoutOrNull "stopped before the balance completed"
        "sync done"
      } ?: "timed out"
    } catch (e: Exception) {
      "failed: ${e.message}"
    } finally {
      BackgroundSync.stop()
    }
    timer.log(outcome)
    Result.success()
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
internal class SyncTimer(private val run: String) {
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
    Log.i(SYNC_TAG, "[$run] $step at ${now - start} ms$since")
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
        // The app's Stores, held work and the kept record are the foreground's; a sync needs none.
        "stores", "work", "keepAccount" -> Result.success(null)
        else -> Result.failure(Exception("not in a background sync"))
      }
    }
    result
      .onSuccess { answer.put("value", it ?: JSONObject.NULL) }
      .onFailure { answer.put("error", it.message ?: it.toString()) }
    reply.postMessage(answer.toString())
  }

  private fun notLoaded() = EngineException("WalletEngineReply", "the background page is gone")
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
