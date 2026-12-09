package money.zk.walletengine

/**
 * What the `WalletEngineWork` log says, in release builds too, and what the work service says in a
 * debuggable build's `WalletEngine` log when Android refuses it (internal-docs/mobile/android.md, "Leaving
 * the app"). Steps and outcomes only, never the words.
 */
internal object WorkLogCopy {
  val storesWhileAway = "the page posted its Stores in the background"
  val nothingToDescribe = "the app has nothing more to describe"
  val askedForService = "asked Android for the work service"
  val serviceRefused = "Android refused the work service"
  val serviceRuns = "the work service runs"
  val serviceStopped = "the work service stopped"

  fun pageWorkStarted(away: Boolean) = "the page's work started, in the background: $away"

  fun pageWorkEnded(away: Boolean) = "the page's work ended, in the background: $away"

  fun proofEnded(away: Boolean) = "the native proof ended, in the background: $away"

  fun paymentEnded(sent: Boolean, away: Boolean) = "the app said the payment ended, sent: $sent, in the background: $away"

  fun described(done: Int, total: Int, away: Boolean) = "the app described step $done of $total, in the background: $away"

  fun timedOut(paymentRunning: Boolean) = "the work service's time ran out, with a payment running: $paymentRunning"

  fun serviceRefusedBecause(reason: String?) = "Android refused the work service: $reason"

  fun notificationRefused(reason: String?) = "Android refused the payment's notification: $reason"

  fun notInForeground(reason: String?) = "the work service could not come to the foreground: $reason"
}
