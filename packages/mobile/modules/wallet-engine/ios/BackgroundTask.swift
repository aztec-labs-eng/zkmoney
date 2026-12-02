import BackgroundTasks
import Foundation
import OSLog

/// The page's work held as a continued processing task, on iOS 26 and later. iOS keeps the app
/// running for it once the person leaves, past the background time an `AppLifecycle.Hold` gets,
/// and shows its words and progress in a Live Activity, in the Dynamic Island and on the Lock
/// Screen, where the person can stop it (docs/mobile/README.md, "Leaving the app").
@MainActor
final class BackgroundTask {
  /// What the Live Activity says, and how many of the work's steps are done. `stalled` is what it
  /// says in place of `subtitle` once the app can no longer follow the work while it is away.
  struct Words: Equatable {
    let title: String
    let subtitle: String
    let done: Int64
    let total: Int64
    var stalled: String? = nil
  }

  /// Each task's identifier is this and a new suffix, which `BGTaskSchedulerPermittedIdentifiers`
  /// in `app.config.ts` permits. iOS ends an app that registers one identifier twice.
  private static let prefix = "\(Bundle.main.bundleIdentifier ?? "money.zk.mobile").work."
  /// The bar's units for each step, which it creeps through while the step runs.
  private static let unit: Int64 = 10_000
  /// In Release too: what the app told the Live Activity, and the task's start and end, which say
  /// whether it heard the payment while the app was away. Steps and outcomes only, never the words.
  /// Its lines are in `WorkLogCopy`.
  nonisolated static let log = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "money.zk.mobile", category: "work")

  private var words: Words
  /// The step the bar last started, which it creeps on from.
  private var step: Int64?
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
    task.progress.totalUnitCount = words.total * Self.unit
    guard step != words.done else { return }
    step = words.done
    // Never none: iOS reads a task that reports no progress as stuck.
    task.progress.completedUnitCount = words.done * Self.unit + 1
  }

  /// Moves the bar a hundredth of the way to the next step's mark, which it never reaches.
  private func creep() {
    guard #available(iOS 26.0, *), !ended, let task = task as? BGContinuedProcessingTask else {
      return
    }
    let mark = (words.done + 1) * Self.unit - 1
    let completed = task.progress.completedUnitCount
    guard completed < mark else { return }
    task.progress.completedUnitCount = completed + max(1, (mark - completed) / 100)
  }

  /// The work ended, and the Live Activity goes, saying `last` when the app named how it ended: its
  /// bar fills when the work `succeeded`, and stays where it was when it failed. A second call does
  /// nothing.
  func end(succeeded: Bool, saying last: Words? = nil) {
    guard !ended else { return }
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
