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
 * reaches the next step by itself, and moves on for at least 10 minutes. Used on the main thread
 * only.
 */
class WorkBar(total: Int, private val pace: List<StepPace>) {
  private companion object {
    /** A step's seconds when the app gave no pace for it. */
    const val UNKNOWN_S = 60.0
    const val BY_USUAL = 0.9
    const val UNITS_PER_SECOND = 10_000.0
    /**
     * The units at a step's end the creep keeps for one each second, so the bar moves on through a
     * step that lasts minutes. iOS ends a task whose bar stands still.
     */
    const val TAIL = 600
    /** The share of the first step that preparing and the passkey creep through before the work. */
    const val WAITING_SHARE = 0.1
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
  private var waiting = false

  /**
   * Step `done` runs, or is `waiting` for its work to start, as a payment waits on the network and
   * the passkey before it proves: the bar starts it at its mark, and never moves back.
   */
  fun show(done: Int, waiting: Boolean = false) {
    this.waiting = waiting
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
    val start = mark(step)
    val end = if (waiting) start + ((mark(step + 1) - start) * WAITING_SHARE).toInt() else mark(step + 1) - 1
    if (progress >= end) return
    val rate = 1 - (1 - BY_USUAL).pow(1 / seconds(step, away))
    progress = min(end, progress + max(1, (max(0, end - TAIL - progress) * rate).toInt()))
  }

  fun fill() {
    progress = length
  }

  private fun seconds(step: Int, away: Boolean): Double =
    pace.getOrNull(step)?.let { max(if (away) it.away else it.front, 1.0) } ?: UNKNOWN_S

  private fun mark(step: Int) = marks[step.coerceIn(0, marks.size - 1)]
}
