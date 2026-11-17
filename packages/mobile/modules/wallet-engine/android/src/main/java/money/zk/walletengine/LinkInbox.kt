package money.zk.walletengine

/**
 * The app link the app was last opened with. A paylink's fragment is a bearer secret, so the link
 * goes from here to the wallet page, or to the browser, and never to JavaScript or a log. It
 * mirrors `LinkInbox` in `ios/UniversalLinks.swift`, and takes the clock as an argument, so JVM
 * tests drive it. Used on the main thread only.
 */
internal class LinkInbox(
  /** Milliseconds on a clock that only goes forward. */
  private val now: () -> Long,
) {
  /** Hears that a link arrived. The links module sets it once JavaScript listens. */
  var onLink: () -> Unit = {}
  /** The link the page has not read yet. */
  private var held: String? = null
  /** The link the page read last, which the web wallet takes when the app has no screen for it. */
  private var opened: String? = null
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
    held = url
    onLink()
    return true
  }

  /** The link the page has not read, which becomes the one it read last. Null when none waits. */
  fun take(): String? {
    val url = held ?: return null
    held = null
    opened = url
    return url
  }

  /** The link the page read last, for the browser, where the web wallet takes it. Null when none. */
  fun toBrowser(): String? {
    val url = opened ?: return null
    opened = null
    sent = url to now()
    return url
  }

  private companion object {
    /** How long the link the app handed to the browser stays one it drops. */
    const val BOUNCE_MILLIS = 5_000L
  }
}
