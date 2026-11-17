package money.zk.walletengine

/**
 * Tells the page when the app leaves and returns to the foreground, and keeps the app running
 * while work that Android could stop runs (docs/mobile/android.md, "Leaving the app"). Android
 * comes in through three functions, so JVM tests drive it. Used on the main thread only.
 */
internal class AppLifecycle(
  /** Starts the foreground service. False when Android refused it. */
  private val keepAlive: () -> Boolean,
  /** Stops the foreground service. */
  private val release: () -> Unit,
  private val inForeground: () -> Boolean,
  /** Posted when the app leaves while the page's operation would pause with it. */
  private val notice: Notice,
) {
  /** The notification the app posts on leaving (`LeaveNotice.kt`). */
  interface Notice {
    fun appLeft()
    fun withdraw()
    fun disarm()
  }

  /** Hears what to tell the page: "foreground", "background" or "expired". */
  var tell: (String) -> Unit = {}
  /** The holds open now. */
  private var holds = 0
  /** The page's work, from its "start" to its "end". */
  private var pageWork: Hold? = null
  /** Whether the page that loaded last has heard where the app is. */
  private var told = false
  /** Whether the service runs for the holds, from `keepAlive` until `release`. */
  private var kept = false

  fun left() {
    notice.appLeft()
    tell("background")
    if (holds > 0) keep()
  }

  /** Holds stay open, so work that outlived the service gets it again the next time the app leaves. */
  fun returned() {
    letGo()
    notice.withdraw()
    tell("foreground")
  }

  /**
   * The page posted a state, so its entry is on `window`. The first since it loaded hears where
   * the app is: a page that loads in the background would poll otherwise.
   */
  fun pagePosted() {
    if (told) return
    told = true
    tell(if (inForeground()) "foreground" else "background")
  }

  fun pageWorkStarted() {
    if (pageWork == null) pageWork = hold()
  }

  /** The page needs no more time, so leaving loses nothing: a notice that went out is withdrawn. */
  fun pageWorkEnded() {
    pageWork?.end()
    pageWork = null
    notice.withdraw()
  }

  /** The page loaded again, or its process ended: its work went with it. */
  fun pageReplaced() {
    pageWorkEnded()
    notice.disarm()
    told = false
  }

  /** Keeps the app running while it is away, until the hold ends or Android ends the service. */
  fun hold(): Hold {
    val hold = Hold()
    holds++
    if (!inForeground()) keep()
    return hold
  }

  /** Android ended the service, or refused it. The holds stay open. */
  fun expired() {
    letGo()
    tell("expired")
  }

  private fun keep() {
    if (kept) return
    kept = keepAlive()
    if (!kept) expired()
  }

  private fun letGo() {
    kept = false
    release()
  }

  /** One piece of work the app keeps running for. */
  inner class Hold internal constructor() {
    private var open = true

    /** A second call does nothing. */
    fun end() {
      if (!open) return
      open = false
      holds--
      if (holds == 0) letGo()
    }
  }
}
