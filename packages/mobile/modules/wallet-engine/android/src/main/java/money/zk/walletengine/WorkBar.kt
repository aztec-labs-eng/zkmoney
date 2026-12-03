package money.zk.walletengine

import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * How long one of a payment's steps usually takes on this phone, in seconds, with the app in
 * front or away, and how many proof steps the native prover streams in it, as the app learned them
 * (src/logic/payment/workPace.ts).
 */
data class StepPace(val front: Double, val away: Double, val parts: Int?)

/**
 * The payment notification's bar for one payment of `total` steps, as iOS's (BackgroundTask.swift):
 * each step as long as it usually takes in front, a creep each second toward the next step that
 * covers 90% of the step by the time it usually takes, and a move on each proof step. It never
 * reaches the next step by itself. Used on the main thread only.
 */
class WorkBar(total: Int, private val pace: List<StepPace>) {
  private companion object {
    /** A step's seconds when the app gave no pace for it. */
    const val UNKNOWN_S = 60.0
    const val BY_USUAL = 0.9
    const val UNITS_PER_SECOND = 100.0
  }

  /** Where each step starts on the bar, and its end last. */
  val marks: List<Int> = (0 until max(total, 0)).runningFold(0) { at, step ->
    at + max((seconds(step, away = false) * UNITS_PER_SECOND).toInt(), 1)
  }
  val length get() = marks.last()
  var progress = 0
    private set
  private var step = -1
  private var parts = 0

  /** Step `done` runs: the bar starts it at its mark, and never moves back. */
  fun show(done: Int) {
    if (done == step) return
    step = done
    parts = 0
    progress = max(progress, min(mark(done) + 1, length))
  }

  /**
   * The native prover took one more of the proof's steps. With how many the step usually streams,
   * the bar moves to that share of the step, ahead of its creep.
   */
  fun provedPart() {
    parts++
    val expected = pace.getOrNull(step)?.parts?.takeIf { it > 0 } ?: return
    val start = mark(step)
    progress = max(progress, start + (mark(step + 1) - start) * min(parts, expected) / (expected + 1))
  }

  /** One second's creep toward the next step, at the pace for the app `away` or in front. */
  fun creep(away: Boolean) {
    val next = mark(step + 1) - 1
    if (progress >= next) return
    val rate = 1 - (1 - BY_USUAL).pow(1 / seconds(step, away))
    progress += max(1, ((next - progress) * rate).toInt())
  }

  fun fill() {
    progress = length
  }

  private fun seconds(step: Int, away: Boolean): Double =
    pace.getOrNull(step)?.let { max(if (away) it.away else it.front, 1.0) } ?: UNKNOWN_S

  private fun mark(step: Int) = marks[step.coerceIn(0, marks.size - 1)]
}
