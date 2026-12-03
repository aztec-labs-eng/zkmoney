package money.zk.walletengine

import kotlin.math.max
import kotlin.math.min

/**
 * The bar the app drew for a payment (`workBar` in src/logic/payment/workPace.ts): where each step
 * starts and the bar ends, each step's share of what is left that a second's creep covers with the
 * app in front or away, and its proof steps, where a waiting step stops, and the units each step
 * keeps at its end for one each second.
 */
data class BarPlan(val marks: List<Int>, val steps: List<BarStep>, val waitingEnd: Int, val tail: Int)

data class BarStep(val front: Double, val away: Double, val parts: Int?)

/**
 * The payment notification's bar, as iOS's (BackgroundTask.swift), moved as `plan` says: a creep
 * each second toward the next step, which it never reaches by itself, and a move on each proof
 * step. Used on the main thread only.
 */
class WorkBar(private val plan: BarPlan) {
  val length get() = plan.marks.last()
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
    val expected = plan.steps.getOrNull(step)?.parts?.takeIf { it > 0 } ?: return
    val start = mark(step)
    progress = max(progress, start + (mark(step + 1) - start) * min(parts, expected) / (expected + 1))
  }

  /** One second's creep toward the next step, at the share for the app `away` or in front. */
  fun creep(away: Boolean) {
    val share = plan.steps.getOrNull(step)?.let { if (away) it.away else it.front } ?: return
    val end = if (waiting) min(plan.waitingEnd, mark(step + 1) - 1) else mark(step + 1) - 1
    if (progress >= end) return
    progress = min(end, progress + max(1, (max(0, end - plan.tail - progress) * share).toInt()))
  }

  fun fill() {
    progress = length
  }

  private fun mark(step: Int) = plan.marks[step.coerceIn(0, plan.marks.size - 1)]
}
