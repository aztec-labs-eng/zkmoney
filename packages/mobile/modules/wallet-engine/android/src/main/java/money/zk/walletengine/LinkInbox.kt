package money.zk.walletengine

/**
 * The link the phone opened the app with, held for the wallet page (internal-docs/mobile/android.md,
 * "Links"). A paylink's fragment is a bearer secret, so a link goes from here to the page or to the
 * browser, and never to JavaScript or a log. It holds the link that arrived last until the page
 * answers it, and then the link the page answered until the app is done with it, so a page that
 * Android reloaded gets it again. It mirrors `ios/LinkInbox.swift`, and takes the clock as an
 * argument, so JVM tests drive it. Used on the main thread only.
 */
internal class LinkInbox(
  /** Milliseconds on a clock that only goes forward. */
  private val now: () -> Long,
) {
  /** Hears that a link arrived. The links module sets it once JavaScript listens. */
  var onLink: () -> Unit = {}
  /** The link that arrived last, which the page has not answered yet. */
  private var pending: String? = null
  /** The link the page answered last, until the app is done with it. */
  private var current: String? = null
  /** The link the app last handed to the browser, and when. */
  private var sent: Pair<String, Long>? = null

  /**
   * Holds `url` when it is an https link on zk.money. Android opens the app only with links on
   * the hosts its intent filters name; this keeps any other URL out all the same.
   */
  fun receive(scheme: String?, host: String?, url: String): Boolean {
    val name = host?.lowercase() ?: return false
    if (scheme != "https" || (name != "zk.money" && !name.endsWith(".zk.money"))) return false
    // Should the browser hand the app its own link back, opening it again would loop.
    sent?.let { (link, at) -> if (link == url && now() - at < BOUNCE_MILLIS) return false }
    pending = url
    onLink()
    return true
  }

  /** The link to hand the page: the one that arrived last, else the one it answered. Null when none. */
  fun next(): String? = pending ?: current

  /**
   * The page answered `url`, which is now the current link. False when a newer link arrived while
   * the page read it, or the app was done with it since: the answer is out of date.
   */
  fun answered(url: String): Boolean {
    if (pending == url) {
      pending = null
      current = url
      return true
    }
    return pending == null && current == url
  }

  /** The app is done with the current link: the person closed it, or its claim settled. */
  fun done() {
    current = null
  }

  /** The current link, for the browser, which the app then forgets. Null when none. */
  fun toBrowser(): String? {
    val url = current ?: return null
    current = null
    sent = url to now()
    return url
  }

  private companion object {
    /** How long the link the app handed to the browser stays one it drops. */
    const val BOUNCE_MILLIS = 5_000L
  }
}
