package money.zk.walletengine

import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * App links, from Android to the wallet page. JavaScript hears only that a link arrived: the URL,
 * whose fragment can be a bearer secret, goes to the page without it. The counterpart of
 * `ios/WalletLinksModule.swift`.
 */
class WalletLinksModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WalletLinks")

    Events("onLink")

    OnStartObserving("onLink") {
      appContext.mainQueue.launch { AppLinks.inbox.onLink = { sendEvent("onLink") } }
    }

    /**
     * Hands the link the app was last opened with to the page's `openLink`, and resolves with the
     * page's reply. Null when no link waits.
     */
    AsyncFunction("open") Coroutine { ->
      withContext(Dispatchers.Main) {
        val url = AppLinks.inbox.take() ?: return@withContext null
        WalletEngineModule.started().request("openLink", JSONObject().put("url", url).toString())
      }
    }

    /** Opens the link the page read last in the browser, where the web wallet takes it. */
    AsyncFunction("openInBrowser") Coroutine { ->
      withContext(Dispatchers.Main) {
        val context = appContext.reactContext ?: return@withContext
        AppLinks.openInBrowser(context, AppLinks.inbox.toBrowser() ?: return@withContext)
      }
    }
  }
}
