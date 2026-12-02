package money.zk.walletengine

import android.app.Activity
import android.content.Context
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ProcessLifecycleOwner
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal const val TAG = "WalletEngine"

/**
 * Relays the app's requests to the wallet engine in the app's JavaScript, and the engine's messages
 * to the handlers that sign, create passkeys and keep the store key. Both cross as JSON text,
 * through the module's events and functions. Used on the main thread only.
 */
internal class EngineHost(
  context: Context,
  private val activity: () -> Activity?,
  private val send: (String, Map<String, Any?>) -> Unit,
) {
  companion object {
    /** How long a sign-in's answer waits for the engine to start. */
    private const val LOAD_LIMIT_MS = 120_000L
  }

  /** Hears each state the engine posts. */
  var onState: (String?) -> Unit = {}
  /** Hears each batch of Store values the app subscribed to, as JSON text. */
  var onStores: (String) -> Unit = {}
  /** The last state the engine posted, for an app that starts listening after it. */
  var state: String? = null
    private set
  /** The engine has posted since it last started: it takes requests. */
  private var loaded = false
  /** Signs the payments the engine sends. */
  val signer = PaymentSigner()
  /** Creates the passkey a sign-up asks for. */
  val creator = PasskeyCreator()
  private val app = context.applicationContext
  private val storeKey = StoreKey(app)
  private val kept = KeptAccount.shared(app)
  /** The app's requests the engine has not answered yet, by id. */
  private val replies = mutableMapOf<String, CompletableDeferred<String>>()
  /** Tells the engine about the app's lifecycle, and keeps its work running while the app is away. */
  private val lifecycle: AppLifecycle

  init {
    // The app's process, not the activity: a passkey sheet pauses the activity.
    val process = ProcessLifecycleOwner.get().lifecycle
    lifecycle = AppLifecycle(
      keepAlive = { WorkService.start(app) },
      release = WorkService::stop,
      inForeground = { process.currentState.isAtLeast(Lifecycle.State.STARTED) },
    )
    lifecycle.tell = { event -> send("onEngineLifecycle", mapOf("event" to event)) }
    WorkService.timedOut = lifecycle::expired
    process.addObserver(LifecycleEventObserver { _, event ->
      when (event) {
        Lifecycle.Event.ON_START -> lifecycle.returned()
        Lifecycle.Event.ON_STOP -> lifecycle.left()
        else -> {}
      }
    })
  }

  /**
   * Returns once the engine can take a request, or throws after two minutes. A sign-in may be
   * asked while the engine still starts, and the passkey's answer waits here for it.
   */
  suspend fun untilLoaded() {
    withTimeoutOrNull(LOAD_LIMIT_MS) { while (!loaded) delay(250) } ?: throw EngineException(
      "WalletEnginePageNotLoaded", "The wallet engine did not start in time to take the passkey's answer.")
  }

  /** The engine's reply to `method`, as JSON. */
  suspend fun request(method: String, params: String): String {
    val id = UUID.randomUUID().toString()
    val reply = CompletableDeferred<String>()
    replies[id] = reply
    try {
      send("onEngineRequest", mapOf("id" to id, "method" to method, "params" to params))
      return reply.await()
    } finally {
      replies.remove(id)
    }
  }

  /** The engine's answer to the request `id`. */
  fun reply(id: String, reply: String?, error: String?) {
    val request = replies[id] ?: return
    if (reply != null) request.complete(reply)
    else request.completeExceptionally(
      EngineException("WalletEngineReply", error ?: "The wallet engine replied without text."))
  }

  /** A message from the engine, as a web view's page posted them. */
  suspend fun message(kind: String?, body: String?): String? {
    when {
      kind == "state" && body != null -> {
        loaded = true
        state = body
        onState(body)
        lifecycle.pagePosted()
      }
      kind == "replaced" -> {
        // A fresh engine holds no account: after a sign-out.
        loaded = false
        signer.credential = null
        lifecycle.pageReplaced()
      }
      kind == "stores" && body != null -> onStores(body)
      kind == "work" && body == "start" -> lifecycle.pageWorkStarted()
      kind == "work" && body == "end" -> lifecycle.pageWorkEnded()
      kind == "sign" && body != null -> return signer.sign(body, activity, app)
      kind == "create" && body != null -> return creator.create(body, activity(), app)
      kind == "read" && body != null -> return creator.read(body, activity(), app)
      kind == "storeKey" -> return storeKey.read()
      kind == "app" -> return AppVersion.of(app).json()
      kind == "forgetStoreKey" -> storeKey.forget()
      // The Keystore may sit in StrongBox, whose calls are slow for the main thread.
      kind == "keepAccount" && body != null -> withContext(Dispatchers.IO) { kept.keep(body) }
      kind == "forgetAccount" -> withContext(Dispatchers.IO) { kept.forget() }
      else -> throw EngineException("WalletEngineRefused", "unknown message")
    }
    return null
  }
}
