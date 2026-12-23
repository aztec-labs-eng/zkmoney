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

    Events("onLink", "onAlert")

    OnStartObserving("onLink") {
      appContext.mainQueue.launch { AppLinks.inbox.onLink = { sendEvent("onLink") } }
    }

    OnStartObserving("onAlert") {
      appContext.mainQueue.launch { AlertInbox.onAlert = { sendEvent("onAlert") } }
    }

    /** The entry of the background check's alert that the person tapped last, once. */
    AsyncFunction("takeAlert") Coroutine { ->
      withContext(Dispatchers.Main) { AlertInbox.take() }
    }

    /**
     * Hands the link that arrived last, else the one the page answered last, to the page's
     * `openLink`, and resolves with the page's reply. Null when no link is held, or when a newer
     * link arrived while the page read this one, which the app then asks for. Rejects when the page
     * cannot answer, and the link stays held.
     */
    AsyncFunction("open") Coroutine { ->
      withContext(Dispatchers.Main) {
        val url = AppLinks.inbox.next() ?: return@withContext null
        val reply = WalletEngineModule.started()
          .request("openLink", JSONObject().put("url", url).toString())
        if (WalletEngineModule.accepted(reply) && !AppLinks.inbox.answered(url)) null else reply
      }
    }

    /** Forgets the link the page answered last: the person closed it, or its claim settled. */
    AsyncFunction("done") Coroutine { ->
      withContext(Dispatchers.Main) { AppLinks.inbox.done() }
    }

    /** Opens the link the page answered last in the browser, and forgets it. */
    AsyncFunction("openInBrowser") Coroutine { ->
      withContext(Dispatchers.Main) {
        val context = appContext.reactContext ?: return@withContext
        AppLinks.openInBrowser(context, AppLinks.inbox.toBrowser() ?: return@withContext)
      }
    }
  }
}
