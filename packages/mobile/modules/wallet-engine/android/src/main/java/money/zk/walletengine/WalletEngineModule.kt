package money.zk.walletengine

import android.app.Activity
import android.content.Context
import android.content.pm.ApplicationInfo
import androidx.core.os.bundleOf
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** An error the app's JavaScript receives, named as the iOS module names it. */
internal class EngineException(code: String, message: String) : CodedException(code, message, null)

class WalletEngineModule : Module() {
  companion object {
    /**
     * One for the process. Reloading the app's JavaScript makes a new module, and a second page
     * could not open the PXE's data while the first holds it.
     */
    private var host: EngineHost? = null

    /** A debug build: one a person can attach a debugger to, which no store build is. */
    internal fun debuggable(context: Context): Boolean =
      (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0

    private fun started(): EngineHost =
      host ?: throw EngineException("WalletEngineNotStarted", "The wallet page has not started.")
  }

  private val context: Context
    get() = appContext.reactContext ?: throw EngineException(
      "WalletEngineNoContext", "The app has no context to host the wallet page yet.")

  private fun activity(): Activity = appContext.currentActivity ?: throw EngineException(
    "WalletEngineNoWindow", "The app has no window to hold the wallet page yet.")

  override fun definition() = ModuleDefinition {
    Name("WalletEngine")

    Events("onState")

    /** Starts the page if it is not running. Resolves with the page's last state, as JSON, or null. */
    AsyncFunction("start") Coroutine { ->
      withContext(Dispatchers.Main) {
        val host = host ?: makeHost()
        appContext.currentActivity?.let(host::attach)
        host.onState = { json -> sendEvent("onState", bundleOf("state" to json)) }
        host.state
      }
    }

    AsyncFunction("request") Coroutine { method: String, params: String ->
      withContext(Dispatchers.Main) {
        // A release build signs in through `signInWithPasskey` alone, so its JavaScript never
        // holds a passkey's answer.
        if (method == "signIn" && !debuggable(context)) {
          throw EngineException("WalletEngineRefused", "Only a passkey sheet's answer signs in.")
        }
        started().request(method, params)
      }
    }

    /** The bundled page's passkey domain, null when it names none. */
    Function("passkeyDomain") {
      PasskeyRequest.bundled(context)?.rpId
    }

    /** An activity made again, as after Android ended it in the background, takes the web view. */
    OnActivityEntersForeground {
      val activity = appContext.currentActivity ?: return@OnActivityEntersForeground
      host?.attach(activity)
    }
  }

  private fun makeHost(): EngineHost {
    val activity = activity()
    if (!EnginePage.bundled(activity.assets)) {
      throw EngineException(
        "WalletEnginePageMissing",
        "The app was built without the wallet page. Run `pnpm engine:sync`, then build it again.")
    }
    if (!EngineHost.supported()) {
      throw EngineException(
        "WalletEngineWebViewOutdated",
        "This phone's Android System WebView is too old to host the wallet. Update it from Google Play.")
    }
    return EngineHost(activity).also { host = it }
  }
}
