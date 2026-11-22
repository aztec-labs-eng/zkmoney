package money.zk.walletengine

/**
 * Whether the launch screen stays up: from each start of the app's activity, a warm one included,
 * until React Native shows the app's first content, or for [SAFETY_MS] at most when it never does. Android
 * comes in through `after`, so JVM tests drive it. [hold] runs on the main thread.
 */
internal class LaunchHold(
  /** Runs `run` after `ms` milliseconds. */
  private val after: (ms: Long, run: () -> Unit) -> Unit,
) {
  companion object {
    const val SAFETY_MS = 5_000L
  }

  /** Read by Android's splash screen before each frame, on the main thread. */
  @Volatile var held = false
    private set
  /** The starts so far, so that one start's timeout never ends a later start's hold. */
  private var starts = 0

  /** The activity started: the launch screen stays until [release], or its timeout. */
  fun hold() {
    val start = ++starts
    held = true
    after(SAFETY_MS) { if (start == starts) held = false }
  }

  /** React Native showed the app's first content. */
  fun release() {
    held = false
  }
}
