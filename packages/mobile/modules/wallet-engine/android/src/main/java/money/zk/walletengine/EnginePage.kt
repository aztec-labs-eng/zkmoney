package money.zk.walletengine

import android.content.res.AssetManager
import android.net.Uri
import android.webkit.MimeTypeMap
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.FileNotFoundException

/**
 * Serves the bundled wallet page at `https://appassets.androidplatform.net/`, a host Android
 * reserves for an app's own content. A page loaded from a file URL gets no response headers, and
 * a secure context needs https, so the web view asks this for every request to that host.
 */
internal class EnginePage(private val assets: AssetManager) {
  companion object {
    const val HOST = "appassets.androidplatform.net"
    const val ORIGIN = "https://$HOST"
    const val START = "$ORIGIN/index.html"
    /** The page's folder in the app's assets, copied there by `pnpm engine:sync`. */
    const val FOLDER = "engine-page"

    // Android's web view ignores COOP. It isolates the page through Document-Isolation-Policy
    // instead, once the page's origin is on the profile's allowlist (`isolate`).
    private val headers = mapOf(
      "Cross-Origin-Opener-Policy" to "same-origin",
      "Cross-Origin-Embedder-Policy" to "require-corp",
      "Cross-Origin-Resource-Policy" to "same-origin",
      "Document-Isolation-Policy" to "isolate-and-require-corp",
    )
    // The web view runs a module script and compiles a wasm stream only under these types.
    private val types = mapOf(
      "wasm" to "application/wasm",
      "js" to "text/javascript",
      "mjs" to "text/javascript",
      "html" to "text/html",
      "json" to "application/json",
    )

    /** Whether the app was built with the page. */
    fun bundled(assets: AssetManager): Boolean =
      assets.list(FOLDER)?.contains("index.html") == true

    fun isOwn(url: Uri?): Boolean =
      url?.scheme == "https" && url.host == HOST && url.port == -1
  }

  /** The asset under the page's folder that `url` names, null when it names anything else. */
  fun asset(url: Uri): String? {
    if (!isOwn(url)) return null
    val segments = url.pathSegments.ifEmpty { listOf("index.html") }
    if (segments.any { it.isEmpty() || it == "." || it == ".." || it.contains('/') }) return null
    return "$FOLDER/${segments.joinToString("/")}"
  }

  /**
   * Lets the page share memory between its threads where the web view can (WebView 153 and later),
   * and serves the page's files to the workers that its workers start. Elsewhere the page stays on
   * one thread. Returns whether the web view isolates the page.
   */
  fun isolate(web: WebView): Boolean {
    val needs = listOf(
      WebViewFeature.MULTI_PROFILE,
      WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST,
      WebViewFeature.SERVICE_WORKER_BASIC_USAGE,
      WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST,
    )
    if (!needs.all(WebViewFeature::isFeatureSupported)) return false
    // A worker that a worker starts belongs to no frame, so the web view asks the service worker
    // client for its script, not the page's client. bb.js starts its proving threads that way.
    ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(object : ServiceWorkerClientCompat() {
      override fun shouldInterceptRequest(request: WebResourceRequest) = response(request.url)
    })
    WebViewCompat.getProfile(web).setCrossOriginIsolatedAllowlist(setOf(ORIGIN))
    return true
  }

  /** The page's file for a request to its host; null leaves any other request to the network. */
  fun response(url: Uri): WebResourceResponse? {
    if (!isOwn(url)) return null
    val asset = asset(url) ?: return missing()
    val stream = try {
      assets.open(asset)
    } catch (_: FileNotFoundException) {
      return missing()
    }
    val extension = asset.substringAfterLast('.', "")
    val type = types[extension]
      ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
      ?: "application/octet-stream"
    return WebResourceResponse(type, null, 200, "OK", headers, stream)
  }

  private fun missing() =
    WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, null)
}
