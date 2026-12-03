import BackgroundTasks
import Foundation
import OSLog
import UIKit

/// The page's work held as a continued processing task, on iOS 26 and later. iOS keeps the app
/// running for it once the person leaves, past the background time an `AppLifecycle.Hold` gets,
/// and shows its words and progress in a Live Activity, in the Dynamic Island and on the Lock
/// Screen, where the person can stop it (docs/mobile/README.md, "Leaving the app").
@MainActor
final class BackgroundTask {
  /// What the Live Activity says, and how many of the work's steps are done. `stalled` is what it
  /// says in place of `subtitle` once the app can no longer follow the work while it is away, and
  /// `waiting` that the first step waits on the network or the passkey before its work starts.
  struct Words: Equatable {
    let title: String
    let subtitle: String
    let done: Int64
    let total: Int64
    var stalled: String? = nil
    /// How long each step usually takes on this phone, which the app learns (`workPace.ts`).
    var pace: [StepPace] = []
    var waiting = false
  }

  /// How long one step usually takes, in seconds, with the app in front and away, and how many
  /// proof steps the native prover streams in it, when known.
  struct StepPace: Equatable {
    let front: Double
    let away: Double
    var parts: Int? = nil
  }

  /// Each task's identifier is this and a new suffix, which `BGTaskSchedulerPermittedIdentifiers`
  /// in `app.config.ts` permits. iOS ends an app that registers one identifier twice.
  private static let prefix = "\(Bundle.main.bundleIdentifier ?? "money.zk.mobile").work."
  /// The seconds a step takes when the app gave no pace for it.
  private static let unknown: Double = 60
  /// How much of a step the creep covers by the time the step usually takes.
  private static let byUsual = 0.9
  /// The bar's units for each second a step is expected to take.
  private static let unitsPerSecond: Double = 10_000
  /// The units at a step's end the creep keeps for one each second, so the bar moves on through a
  /// step that lasts minutes.
  private static let tail: Int64 = 600
  /// The share of the first step that preparing and the passkey creep through before the work.
  private static let waitingShare = 0.1
  /// In Release too: what the app told the Live Activity, and the task's start and end, which say
  /// whether it heard the payment while the app was away. Steps and outcomes only, never the words.
  /// Its lines are in `WorkLogCopy`.
  nonisolated static let log = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "money.zk.mobile", category: "work")

  private var words: Words
  /// The step the bar last started, which it creeps on from, when it started, and how many proof
  /// steps the native prover streamed in it.
  private var step: Int64?
  private var stepStarted = Date()
  private var parts = 0
  /// Where each step starts on the bar, as wide as it usually takes with the app in front, where
  /// the work starts, and where the last ends.
  private var marks: [Int64] = []
  /// The task, once iOS runs it.
  private var task: BGTask?
  private var ended = false
  private var succeeded = false
  private var creeping: Task<Void, Never>?
  private let expired: @MainActor () -> Void

  /// Whether iOS runs the task: from its launch until it ends.
  var running: Bool { task != nil && !ended }

  private init(words: Words, expired: @escaping @MainActor () -> Void) {
    self.words = words
    self.expired = expired
  }

  /// Asks iOS to run the work as a continued processing task, which only an app in front may. Nil
  /// before iOS 26, and when iOS won't run it at once: the background time is all the work gets
  /// then. `expired` runs when iOS ends the task first, or the person stops it.
  static func start(_ words: Words, expired: @escaping @MainActor () -> Void) -> BackgroundTask? {
    guard #available(iOS 26.0, *) else { return nil }
    let work = BackgroundTask(words: words, expired: expired)
    let identifier = prefix + UUID().uuidString
    let registered = BGTaskScheduler.shared.register(
      forTaskWithIdentifier: identifier, using: .main
    ) { [weak work] task in
      MainActor.assumeIsolated {
        guard let work else { return task.setTaskCompleted(success: true) }
        work.launched(task)
      }
    }
    guard registered else {
      log.error("\(WorkLogCopy.notRegistered, privacy: .public)")
      return nil
    }
    let request = BGContinuedProcessingTaskRequest(
      identifier: identifier, title: words.title, subtitle: words.subtitle)
    // A payment's Live Activity that iOS started later, once its step had moved on, would mislead.
    request.strategy = .fail
    do {
      try BGTaskScheduler.shared.submit(request)
    } catch {
      log.error("\(WorkLogCopy.refused(error.localizedDescription), privacy: .public)")
      return nil
    }
    log.notice("\(WorkLogCopy.asked, privacy: .public)")
    return work
  }

  private func launched(_ task: BGTask) {
    guard !ended else { return task.setTaskCompleted(success: succeeded) }
    Self.log.notice("\(WorkLogCopy.runs, privacy: .public)")
    self.task = task
    // iOS may call it on a queue of its own.
    task.expirationHandler = { [weak self] in
      Task { @MainActor in self?.expire() }
    }
    show(words)
    // iOS ends a task whose bar stands still first, and offers to stop it, so the bar moves on each
    // second within a step too: a step can last minutes.
    creeping = Task { @MainActor [weak self] in
      while true {
        try? await Task.sleep(nanoseconds: 1_000_000_000)
        guard let self, !Task.isCancelled else { return }
        self.creep()
      }
    }
  }

  /// Says `words` in the Live Activity from now on. A new step starts the bar at its mark.
  func show(_ words: Words) {
    self.words = words
    guard #available(iOS 26.0, *), !ended, let task = task as? BGContinuedProcessingTask else {
      return
    }
    task.updateTitle(words.title, subtitle: words.subtitle)
    if marks.count != words.total + 1 {
      marks = [0]
      for step in 0..<max(words.total, 0) {
        let width = Int64(seconds(step, away: false) * Self.unitsPerSecond)
        marks.append(marks[marks.count - 1] + max(width, 1))
      }
      task.progress.totalUnitCount = marks[marks.count - 1]
    }
    guard step != words.done else { return }
    logStep()
    step = words.done
    stepStarted = Date()
    parts = 0
    // Never none: iOS reads a task that reports no progress as stuck.
    task.progress.completedUnitCount = max(task.progress.completedUnitCount, mark(words.done) + 1)
  }

  /// The native prover took one more of the proof's steps. With how many the step usually streams,
  /// the bar moves to that share of the step, ahead of its creep.
  func provedPart() {
    parts += 1
    guard #available(iOS 26.0, *), !ended, let task = task as? BGContinuedProcessingTask,
      let step, let expected = pace(step)?.parts, expected > 0
    else { return }
    let start = mark(step)
    let at = start + (mark(step + 1) - start) * Int64(min(parts, expected)) / Int64(expected + 1)
    task.progress.completedUnitCount = max(task.progress.completedUnitCount, at)
  }

  /// Logs how long the step the bar last started took. The app learns the pace from its own timing.
  private func logStep() {
    guard let step else { return }
    let seconds = Date().timeIntervalSince(stepStarted)
    let took = WorkLogCopy.stepTook(step, of: words.total, seconds: seconds, parts: parts)
    Self.log.notice("\(took, privacy: .public)")
  }

  private func pace(_ step: Int64) -> StepPace? {
    step >= 0 && step < Int64(words.pace.count) ? words.pace[Int(step)] : nil
  }

  /// How long `step` usually takes with the app `away` or in front.
  private func seconds(_ step: Int64, away: Bool) -> Double {
    guard let pace = pace(step) else { return Self.unknown }
    return max(away ? pace.away : pace.front, 1)
  }

  /// Where `step` starts on the bar.
  private func mark(_ step: Int64) -> Int64 {
    marks.isEmpty ? 0 : marks[Int(min(max(step, 0), Int64(marks.count - 1)))]
  }

  /// Moves the bar on toward the next step's mark, which it never reaches, at the pace that covers
  /// most of the step by the time it usually takes, then by one unit each second for `tail`. A step
  /// still waiting for its work creeps through its first `waitingShare` only.
  private func creep() {
    guard #available(iOS 26.0, *), !ended, let task = task as? BGContinuedProcessingTask else {
      return
    }
    let start = mark(words.done)
    let end =
      words.waiting
      ? start + Int64(Double(mark(words.done + 1) - start) * Self.waitingShare)
      : mark(words.done + 1) - 1
    let completed = task.progress.completedUnitCount
    guard completed < end else { return }
    let away = UIApplication.shared.applicationState == .background
    // The share of what is left that it covers each second, so it has covered `byUsual` of the step
    // by the time it usually takes.
    let rate = 1 - pow(1 - Self.byUsual, 1 / seconds(words.done, away: away))
    let gap = Double(max(0, end - Self.tail - completed))
    task.progress.completedUnitCount = min(end, completed + max(1, Int64(gap * rate)))
  }

  /// The work ended, and the Live Activity goes, saying `last` when the app named how it ended: its
  /// bar fills when the work `succeeded`, and stays where it was when it failed. A second call does
  /// nothing.
  func end(succeeded: Bool, saying last: Words? = nil) {
    guard !ended else { return }
    if succeeded { logStep() }
    ended = true
    self.succeeded = succeeded
    creeping?.cancel()
    Self.log.notice("\(WorkLogCopy.ended(succeeded: succeeded), privacy: .public)")
    guard let task else { return }
    if #available(iOS 26.0, *), let task = task as? BGContinuedProcessingTask {
      if let last { task.updateTitle(last.title, subtitle: last.subtitle) }
      if succeeded { task.progress.completedUnitCount = task.progress.totalUnitCount }
    }
    task.setTaskCompleted(success: succeeded)
  }

  /// iOS ended the task, or the person stopped it in the Live Activity.
  private func expire() {
    guard !ended else { return }
    Self.log.notice("\(WorkLogCopy.expired, privacy: .public)")
    ended = true
    creeping?.cancel()
    task?.setTaskCompleted(success: false)
    expired()
  }
}
