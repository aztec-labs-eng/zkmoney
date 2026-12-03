import UIKit

/// Whether the app is in the background.
@MainActor var appAway: Bool { UIApplication.shared.applicationState == .background }

/// Tells the page when the app leaves and returns to the foreground, and holds background time
/// while work that iOS would pause runs. On iOS 26 and later it also holds that work as a continued
/// processing task once the app says what its Live Activity shows (docs/mobile/README.md, "Leaving
/// the app").
@MainActor
final class AppLifecycle {
  /// Hears what to tell the page: "foreground", "background" or "expired".
  var tell: (String) -> Void = { _ in }
  /// How long a step may take to follow the native proof while the app is away before the Live
  /// Activity says to open the app.
  static let proofSilence: Duration = .seconds(10)
  /// How long the work the app described outlives the page's work, waiting for the app to say how
  /// it ended, before it ends as failed.
  static let endGrace: Duration = .seconds(10)
  /// The page's work, from its "start" to its "end".
  private var pageWork: Hold?
  /// The work the app described, held as a continued processing task too, until the app says it
  /// ended.
  private var backgroundTask: BackgroundTask?
  /// The work the app described asked iOS for that task, which it does once.
  private var askedForBackgroundTask = false
  /// What the Live Activity says of the work, as the app last told it, until the app says it ended.
  private var words: BackgroundTask.Words?
  /// Whether the page that loaded last has heard where the app is.
  private var told = false

  /// NotificationCenter keeps the observers for the process's life, which is the host's.
  init() {
    let center = NotificationCenter.default
    center.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.tell("background") }
    }
    center.addObserver(
      forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.returned() }
    }
  }

  private func returned() {
    // Work that outlived its background time gets more for the next time the app leaves.
    if pageWork?.ended == true { pageWork = hold("zk.money page work") }
    tell("foreground")
  }

  /// The page posted a state, so its entry is on `window`. The first since it loaded hears where
  /// the app is: a page that loads in the background would poll otherwise.
  func pagePosted() {
    guard !told else { return }
    told = true
    tell(appAway ? "background" : "foreground")
  }

  func pageWorkStarted() {
    if pageWork == nil { pageWork = hold("zk.money page work") }
    startBackgroundTask()
  }

  /// The continued processing task outlives it until the app says how the work ended, which comes
  /// just after. A task the app says nothing more of ends as failed.
  func pageWorkEnded() {
    let away = appAway
    BackgroundTask.log.notice("\(WorkLogCopy.pageWorkEnded(away: away), privacy: .public)")
    pageWork?.end()
    pageWork = nil
    guard let ending = backgroundTask else { return }
    Task { @MainActor [weak self] in
      try? await Task.sleep(for: Self.endGrace)
      guard let self, self.backgroundTask === ending, self.pageWork == nil else { return }
      self.describedWorkEnded(nil, succeeded: false)
    }
  }

  /// What the Live Activity says of the work the page runs, from the app. Words that come while the
  /// page's work is held ask iOS to hold it as a continued processing task.
  func describeWork(_ words: BackgroundTask.Words) {
    let away = appAway
    BackgroundTask.log.notice(
      "\(WorkLogCopy.described(done: words.done, total: words.total, away: away), privacy: .public)")
    self.words = words
    if let backgroundTask { backgroundTask.show(words) } else { startBackgroundTask() }
  }

  /// The native proof ended. A page iOS suspended hears it only once the app returns, so while the
  /// app is away, a step that doesn't follow within `proofSilence` has the Live Activity say to open
  /// the app, which then sends.
  func proofEnded() {
    let away = appAway
    BackgroundTask.log.notice("\(WorkLogCopy.proofEnded(away: away), privacy: .public)")
    guard away, let proving = words, let stalled = proving.stalled, let backgroundTask else { return }
    Task { @MainActor [weak self] in
      try? await Task.sleep(for: Self.proofSilence)
      guard let self, self.backgroundTask === backgroundTask, self.words == proving else { return }
      BackgroundTask.log.notice("\(WorkLogCopy.stalled, privacy: .public)")
      backgroundTask.show(
        BackgroundTask.Words(
          title: proving.title, subtitle: stalled, done: proving.done, total: proving.total))
    }
  }

  /// The app says the work it described ended: `succeeded` once it did what it set out to, with
  /// `last`, the words that say so, when it has them. The continued processing task ends with it.
  func describedWorkEnded(_ last: BackgroundTask.Words?, succeeded: Bool) {
    words = nil
    backgroundTask?.end(succeeded: succeeded, saying: last)
    backgroundTask = nil
    askedForBackgroundTask = false
  }

  /// Asks iOS, once per piece of work the app describes, to hold the page's work as a continued
  /// processing task, which only an app in front may ask for. The background time holds it
  /// whatever iOS answers.
  private func startBackgroundTask() {
    guard !askedForBackgroundTask, pageWork != nil, let words, !appAway else { return }
    askedForBackgroundTask = true
    backgroundTask = BackgroundTask.start(words) { [weak self] in
      // While the background time still holds the work, its own expiry tells the page, once.
      if self?.pageWork?.ended == true { self?.tell("expired") }
    }
  }

  /// The page loaded again, or its process ended: its work went with it, however it stood.
  func pageReplaced() {
    pageWorkEnded()
    describedWorkEnded(nil, succeeded: false)
    told = false
  }

  /// Holds background time for `name` until the hold ends, or until iOS ends it, which the page
  /// hears as "expired". While a continued processing task keeps the app running, the work goes on
  /// and the page hears nothing.
  func hold(_ name: String) -> Hold {
    Hold(name: name) { [weak self] in
      if self?.backgroundTask?.running != true { self?.tell("expired") }
    }
  }

  /// Background time held for one piece of work. iOS grants about 30 seconds of it once the app
  /// leaves the foreground, and calls the expiration handler just before they run out.
  @MainActor
  final class Hold {
    private var task = UIBackgroundTaskIdentifier.invalid

    fileprivate init(name: String, expired: @escaping @MainActor @Sendable () -> Void) {
      // The handler keeps the hold until the task ends, so iOS always gets its end.
      task = UIApplication.shared.beginBackgroundTask(withName: name) {
        MainActor.assumeIsolated {
          expired()
          self.end()
        }
      }
    }

    var ended: Bool { task == .invalid }

    /// Gives the time back. A second call does nothing.
    func end() {
      guard task != .invalid else { return }
      UIApplication.shared.endBackgroundTask(task)
      task = .invalid
    }
  }
}
