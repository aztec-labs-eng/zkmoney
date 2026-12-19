package money.zk.walletengine

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.SharedPreferences
import android.content.MutableContextWrapper
import android.graphics.Color
import android.net.Uri
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

internal const val TAG = "WalletEngine"

/**
 * In release builds too: the payment's steps the app described, the work service's start and end,
 * the page's work, its Store posts and the native proof's end while the app is away. Steps and
 * outcomes only, never the words (internal-docs/mobile/android.md, "Leaving the app").
 */
internal const val WORK_TAG = "WalletEngineWork"

/** The module's preferences: the remembered account, the look, and the payment notification's. */
internal fun walletPreferences(context: Context): SharedPreferences =
  context.getSharedPreferences("money.zk.walletengine", Context.MODE_PRIVATE)

/** Whether the app is away from the front: no activity of it started. */
internal fun appAway() = !ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

/**
 * The wallet page in a web view that never shows. It relays the page's state to the app and the
 * app's requests to the page, both as JSON text, so nothing is converted on the way. Used on the
 * main thread only.
 */
@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
internal class EngineHost(activity: Activity) {
  companion object {
    /** The page's name for this handler, and for its own entry on `window`. */
    private const val BRIDGE = "zkmEngine"
    /** The object the web view puts on the page's `window`, under which the page's handlers post. */
    private const val CHANNEL = "zkmEngineAndroid"
    /** How long a sign-in's answer waits for the page to load. */
    private const val LOAD_LIMIT_MS = 120_000L

    /** Whether this phone's web view has what the host needs. */
    fun supported(): Boolean =
      WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
        WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)

    /**
     * The handlers the page reads on iOS, `window.webkit.messageHandlers`, over the web view's
     * channel: each post resolves with the app's reply, or rejects with its reason.
     */
    private fun handlers(prover: Boolean) = """
      (() => {
        const channel = window.$CHANNEL
        if (!channel || window.webkit) return
        const waiting = new Map()
        let next = 0
        channel.addEventListener("message", (event) => {
          const reply = JSON.parse(event.data)
          const call = waiting.get(reply.id)
          if (!call) return
          waiting.delete(reply.id)
          if ("error" in reply) call.reject(new Error(reply.error))
          else call.resolve(reply.value ?? undefined)
        })
        const handler = (name) => Object.freeze({
          postMessage: (body) => new Promise((resolve, reject) => {
            const id = ++next
            waiting.set(id, { resolve, reject })
            channel.postMessage(JSON.stringify({ id, name, body }))
          }),
        })
        const handlers = { $BRIDGE: handler("$BRIDGE") }
        if ($prover) handlers.${ChonkProver.HANDLER} = Object.freeze({ ...handler("${ChonkProver.HANDLER}"), streams: true })
        Object.defineProperty(window, "webkit", {
          value: Object.freeze({ messageHandlers: Object.freeze(handlers) }),
        })
      })()
    """.trimIndent()

    /** Calls the page's `request`, whose reply comes back on the channel under `id`. */
    private fun call(id: String, method: String, params: String) = """
      (() => {
        if (typeof $CHANNEL === "undefined") return false
        const answer = (reply) => $CHANNEL.postMessage(JSON.stringify({ reply: ${JSONObject.quote(id)}, ...reply }))
        const failed = (e) => answer({ error: String(e?.message ?? e) })
        try {
          const entry = window.$BRIDGE
          if (!entry) throw new Error("the wallet page has not loaded")
          Promise.resolve(entry.request(${JSONObject.quote(method)}, ${JSONObject.quote(params)}))
            .then((value) => answer({ value }), failed)
        } catch (e) {
          failed(e)
        }
        return true
      })()
    """.trimIndent()
  }

  /** Hears each state the page posts, and null when the page's process ends. */
  var onState: (String?) -> Unit = {}
  /** Hears each batch of Store values the app subscribed to, as JSON text. */
  var onStores: (String) -> Unit = {}
  /** Hears each proof step the native prover took in a streamed proof. */
  var onProvedPart: () -> Unit = {}
  /** The last state the page posted, for an app that starts listening after it. */
  var state: String? = null
    private set
  /** The page has put its entry on `window` since it last loaded: it posts its first state right after. */
  private var entered = false
  /**
   * The account a page handed over before it reloaded onto it, until the next page takes it. It
   * rests in memory alone, so a closed app holds none.
   */
  private var handed: String? = null
  /** Signs the payments the page sends. */
  val signer = PaymentSigner()
  /** Creates the passkey a sign-up asks for. */
  val creator = PasskeyCreator()
  /** Makes the phone key a sign-up's choice asks for. */
  val phoneKeys = PhoneKeyMaker()
  /** Tells the page about the app's lifecycle, and keeps its work running while the app is away. */
  private val lifecycle: AppLifecycle

  /** The activity whose window holds the web view: a web view in no window is throttled. */
  private var activity: Activity = activity
  /** The web view's context, which follows the app's current activity. */
  private val context = MutableContextWrapper(activity)
  private val debug = WalletEngineModule.debuggable(activity)
  private val page = EnginePage(activity.assets)
  private val storeKey = StoreKey(activity.applicationContext)
  private val kept = KeptAccount.shared(activity.applicationContext)
  private val prover = ChonkProver.available
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  /** Serializes transfer-check bundle saves, sign-out deletes, and ON_STOP scheduling in arrival order. */
  private val transferCheckMutex = Mutex()
  /** The app's requests the page has not answered yet, by id. */
  private val replies = mutableMapOf<String, Pending>()
  private var web: WebView

  init {
    if (prover) ChonkProver.clear(activity)
    WebView.setWebContentsDebuggingEnabled(debug)
    web = makeWebView()
    attach(activity)
    // The app's process, not the activity: a passkey sheet pauses the activity.
    val app = activity.applicationContext
    val process = ProcessLifecycleOwner.get().lifecycle
    lifecycle = AppLifecycle(
      keepAlive = { WorkService.start(app) },
      release = WorkService::stop,
      inForeground = { process.currentState.isAtLeast(Lifecycle.State.STARTED) },
    )
    lifecycle.tell = { event -> web.evaluateJavascript("window.$BRIDGE?.lifecycle(${JSONObject.quote(event)})", null) }
    WorkService.timedOut = lifecycle::expired
    process.addObserver(LifecycleEventObserver { _, event ->
      when (event) {
        Lifecycle.Event.ON_START -> lifecycle.returned()
        Lifecycle.Event.ON_STOP -> {
          lifecycle.left()
          scope.launch {
            transferCheckMutex.withLock {
              withContext(Dispatchers.IO) { TransferCheck.schedule(app) }
            }
          }
        }
        else -> {}
      }
    })
  }

  /** Moves the web view to `activity`, as after the app's activity is made again. */
  fun attach(activity: Activity) {
    this.activity = activity
    context.baseContext = activity
    val content = activity.findViewById<ViewGroup>(android.R.id.content) ?: return
    if (web.parent === content) return
    (web.parent as? ViewGroup)?.removeView(web)
    content.addView(web, 0, FrameLayout.LayoutParams(1, 1))
  }

  /** Deletes the sealed transfer-check bundle and cancels scheduled jobs under the host's lock. */
  internal fun forgetTransferCheck(app: Context) {
    val appContext = app.applicationContext
    scope.launch {
      transferCheckMutex.withLock {
        withContext(Dispatchers.IO) { TransferCheck.deleteBundle(appContext) }
      }
    }
  }

  /**
   * Returns once the page can take a request, or throws after two minutes. A sign-in may be asked
   * while the page still loads, and the passkey's answer waits here for it.
   */
  suspend fun untilLoaded() {
    withTimeoutOrNull(LOAD_LIMIT_MS) { while (!entered) delay(250) } ?: throw EngineException(
      "WalletEnginePageNotLoaded", "The wallet page did not load in time to take the passkey's answer.")
  }

  /** The page's reply to `method`, as JSON. Throws while the page has no entry on `window`. */
  suspend fun request(method: String, params: String): String {
    val id = UUID.randomUUID().toString()
    val reply = CompletableDeferred<String>()
    replies[id] = Pending(reply, taken = entered)
    try {
      web.evaluateJavascript(call(id, method, params)) { sent ->
        if (sent != "true") reply.completeExceptionally(notLoaded())
      }
      return reply.await()
    } finally {
      replies.remove(id)
    }
  }

  private fun makeWebView(): WebView = WebView(context).apply {
    settings.javaScriptEnabled = true
    settings.domStorageEnabled = true
    settings.allowFileAccess = false
    settings.allowContentAccess = false
    settings.javaScriptCanOpenWindowsAutomatically = false
    settings.setSupportMultipleWindows(false)
    setBackgroundColor(Color.TRANSPARENT)
    alpha = 0.01f
    isFocusable = false
    isFocusableInTouchMode = false
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    setOnTouchListener { _, _ -> true }
    webViewClient = Client()
    // Test only: in any build, so the page's [boot] lines and warnings reach logcat.
    webChromeClient = Console()
    // Only frames of the page's own origin get the channel; of those, only the page is heard.
    val origin = setOf(EnginePage.ORIGIN)
    WebViewCompat.addWebMessageListener(this, CHANNEL, origin, this@EngineHost::hear)
    WebViewCompat.addDocumentStartJavaScript(this, handlers(prover), origin)
    val isolated = page.isolate(this)
    // Test only: logged in any build, beside the page's own [boot] line for crossOriginIsolated.
    Log.i(TAG, "[wallet page] cross-origin isolation ${if (isolated) "allowed" else "not supported"}")
    loadUrl(EnginePage.START)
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
      settle(body)
      return
    }
    val id = body.optInt("id")
    val answer = { value: Any?, error: String? ->
      val text = JSONObject().put("id", id)
      if (error != null) text.put("error", error) else text.put("value", value ?: JSONObject.NULL)
      reply.postMessage(text.toString())
    }
    when (body.optString("name")) {
      BRIDGE -> receive(body.optJSONObject("body"), answer)
      ChonkProver.HANDLER -> if (prover) prove(body.opt("body"), answer) else answer(null, "unknown message")
      else -> answer(null, "unknown sender")
    }
  }

  private fun receive(message: JSONObject?, answer: (Any?, String?) -> Unit) {
    val kind = message?.optString("kind")
    val text = message?.opt("body") as? String
    when {
      kind == "state" && text != null -> {
        entered = true
        state = text
        onState(text)
        lifecycle.pagePosted()
        answer(null, null)
      }
      kind == "stores" && text != null -> {
        if (appAway()) Log.i(WORK_TAG, WorkLogCopy.storesWhileAway)
        onStores(text)
        answer(null, null)
      }
      kind == "work" && text == "start" -> {
        Log.i(WORK_TAG, WorkLogCopy.pageWorkStarted(appAway()))
        lifecycle.pageWorkStarted()
        answer(null, null)
      }
      kind == "work" && text == "end" -> {
        Log.i(WORK_TAG, WorkLogCopy.pageWorkEnded(appAway()))
        lifecycle.pageWorkEnded()
        answer(null, null)
      }
      kind == "sign" && text != null -> respond(answer) {
        signer.sign(text, { activity }, activity.applicationContext)
      }
      kind == "create" && text != null -> respond(answer) {
        creator.create(text, activity, activity.applicationContext)
      }
      kind == "read" && text != null -> respond(answer) {
        creator.read(text, { activity }, activity.applicationContext)
      }
      // The Keystore may sit in StrongBox, whose calls are slow for the main thread.
      kind == "phoneKey" && text != null -> respond(answer) {
        withContext(Dispatchers.IO) { PhoneKeyMaker.state(activity.applicationContext, text) }
      }
      kind == "makePhoneKey" && text != null -> respond(answer) {
        phoneKeys.make(activity, activity.applicationContext, text)
      }
      kind == "forgetPhoneKey" -> respond(answer) { phoneKeys.forget(activity.applicationContext) }
      kind == "signPhoneKey" && text != null -> respond(answer) {
        signer.signPhoneKey(text, { activity }, activity.applicationContext)
      }
      kind == "storeKey" -> runCatching { storeKey.read() }
        .onSuccess { answer(it, null) }
        .onFailure { answer(null, it.message ?: "the store key could not be read") }
      kind == "app" -> runCatching { AppVersion.of(activity.applicationContext).json() }
        .onSuccess { answer(it, null) }
        .onFailure { answer(null, it.message ?: "the app's version could not be read") }
      kind == "transferCheckBundle" && text != null -> scope.launch {
        val app = activity.applicationContext
        runCatching {
          transferCheckMutex.withLock {
            withContext(Dispatchers.IO) { TransferCheck.saveBundle(app, text) }
            if (appAway()) {
              withContext(Dispatchers.IO) { TransferCheck.scheduleIfIdle(app) }
            }
          }
        }
          .onSuccess { answer(null, null) }
          .onFailure { answer(null, it.message ?: "the transfer-check bundle could not be saved") }
      }
      kind == "forgetStoreKey" -> scope.launch {
        val app = activity.applicationContext
        runCatching {
          transferCheckMutex.withLock {
            withContext(Dispatchers.IO) {
              TransferCheck.deleteBundle(app)
              storeKey.forget()
            }
          }
        }
          .onSuccess { answer(null, null) }
          .onFailure { answer(null, it.message ?: "the store key could not be deleted") }
      }
      // The Keystore may sit in StrongBox, whose calls are slow for the main thread.
      kind == "keepAccount" && text != null -> scope.launch {
        runCatching { withContext(Dispatchers.IO) { kept.keep(text) } }
          .onSuccess { answer(null, null) }
          .onFailure { answer(null, it.message ?: "the account could not be kept") }
      }
      kind == "handOffAccount" && text != null -> {
        handed = text
        answer(null, null)
      }
      // The page that loads next opens the account, whose passkey signs its payments.
      kind == "takeHandedAccount" -> {
        val record = handed
        handed = null
        record?.let { KeptAccount.credential(it) }
          ?.let { runCatching { Base64.getUrlDecoder().decode(it) }.getOrNull() }
          ?.let { signer.credential = it }
        answer(record, null)
      }
      kind == "forgetAccount" -> {
        handed = null
        scope.launch {
          runCatching { withContext(Dispatchers.IO) { kept.forget() } }
            .onSuccess { answer(null, null) }
            .onFailure { answer(null, it.message ?: "the kept account could not be deleted") }
        }
      }
      else -> answer(null, "unknown message")
    }
  }

  /** Replies with what `work` gives, or with why it failed. */
  private fun respond(answer: (Any?, String?) -> Unit, work: suspend () -> Any?) {
    scope.launch {
      try {
        answer(work(), null)
      } catch (e: Exception) {
        answer(null, e.message ?: e.toString())
      }
    }
  }

  /** Replies as `respond` does, and keeps the app running until it has. */
  private fun respondHeld(answer: (Any?, String?) -> Unit, work: suspend () -> Any?) {
    val hold = lifecycle.hold()
    respond({ value, error ->
      try {
        answer(value, error)
      } finally {
        hold.end()
      }
    }, work)
  }

  /** Proves the steps the page sent and replies with the proof's two forms, all as base64. */
  private fun prove(body: Any?, answer: (Any?, String?) -> Unit) {
    if (body is JSONObject) return stream(body, answer)
    val steps = decode(body as? String) ?: return answer(null, "the steps are not base64")
    respondHeld(answer) {
      proofReply(ChonkProver.prove(activity.applicationContext, steps))
    }
  }

  /**
   * A streamed proof's message: `{ step, first }` adds a step, as base64, and `{ finish: true }`
   * replies with the proof as `prove` does. `hear` runs on the main thread and `scope` starts each
   * coroutine at once, so each message reaches the prover's queue in the order the page sent it.
   */
  private fun stream(body: JSONObject, answer: (Any?, String?) -> Unit) {
    val context = activity.applicationContext
    if (body.optBoolean("finish")) {
      return respondHeld(answer) { proofReply(ChonkProver.finish(context)) }
    }
    val step = decode(body.optString("step")) ?: return answer(null, "the step is not base64")
    respondHeld(answer) {
      ChonkProver.step(context, step, body.optBoolean("first"))
      WorkService.provedPart()
      onProvedPart()
      null
    }
  }

  /** The bytes of non-empty base64 text, or null. */
  private fun decode(text: String?): ByteArray? =
    text?.takeIf { it.isNotEmpty() }?.let { runCatching { Base64.getDecoder().decode(it) }.getOrNull() }

  /** The proof's reply. The native proof ended, which the `WalletEngineWork` log records. */
  private fun proofReply(proof: ChonkProver.Proof): JSONObject {
    Log.i(WORK_TAG, WorkLogCopy.proofEnded(appAway()))
    val encoder = Base64.getEncoder()
    return JSONObject()
      .put("proof", encoder.encodeToString(proof.fields))
      .put("compressed", encoder.encodeToString(proof.compressed))
  }

  /** The page's answer to one of the app's requests. */
  private fun settle(body: JSONObject) {
    val reply = replies[body.optString("reply")]?.reply ?: return
    when {
      body.has("error") -> reply.completeExceptionally(
        EngineException("WalletEngineReply", body.optString("error")))
      body.opt("value") is String -> reply.complete(body.getString("value"))
      else -> reply.completeExceptionally(
        EngineException("WalletEngineReply", "The wallet page replied without text."))
    }
  }

  /**
   * A page that loads holds no account and runs no work: after a sign-out, or after the last page's
   * process died.
   */
  private fun loaded() {
    entered = false
    signer.credential = null
    lifecycle.pageReplaced()
    // The last page took these requests and went away before it replied. One asked before it had
    // entered never reached it.
    for (pending in replies.values)
      pending.reply.completeExceptionally(if (pending.taken) lost() else notLoaded())
  }

  /**
   * Android kills a web view's process to free memory. A web view whose process died cannot load
   * again, so a new one boots the page on its saved data.
   */
  private fun replace() {
    val dead = web
    (dead.parent as? ViewGroup)?.removeView(dead)
    dead.destroy()
    state = null
    onState(null)
    loaded()
    web = makeWebView()
    attach(activity)
  }

  private fun notLoaded() =
    EngineException("WalletEnginePageNotLoaded", "the wallet page has not loaded")

  /** What the page ran may go on in the page that loads next, which restores a payment. */
  private fun lost() =
    EngineException("WalletEnginePageLost", "the wallet page went away before it replied")

  /** A request the page has not answered, and whether a page that had entered took it. */
  private class Pending(val reply: CompletableDeferred<String>, val taken: Boolean)

  private inner class Client : WebViewClient() {
    override fun shouldInterceptRequest(
      view: WebView,
      request: WebResourceRequest,
    ): WebResourceResponse? = page.response(request.url)

    /** The page never leaves its own origin; anything else is refused. */
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
      val own = EnginePage.isOwn(request.url)
      if (!own && debug) Log.w(TAG, "[wallet page] refused navigation to ${request.url}")
      return !own
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
      if (view === web) loaded()
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      if (view === web) replace()
      return true
    }

    override fun onReceivedError(
      view: WebView,
      request: WebResourceRequest,
      error: WebResourceError,
    ) {
      if (debug) Log.w(TAG, "[wallet page] could not load ${request.url}: ${error.description}")
    }
  }

  /** A web view that never shows has no console, so a debug build logs the page's errors. */
  private class Console : WebChromeClient() {
    override fun onConsoleMessage(message: ConsoleMessage): Boolean {
      // Test only: the boot's milestones reach logcat in any build, to time a first sync.
      if (message.message().startsWith("[boot]")) Log.i(TAG, "[wallet page] ${message.message()}")
      if (message.messageLevel() == ConsoleMessage.MessageLevel.WARNING) Log.w(TAG, "[wallet page] ${message.message()}")
      if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
        Log.w(TAG, "[wallet page] ${message.message()} (${message.sourceId()}:${message.lineNumber()})")
      }
      return true
    }
  }
}
