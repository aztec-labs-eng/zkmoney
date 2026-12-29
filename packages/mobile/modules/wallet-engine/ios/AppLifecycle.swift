import UIKit

/// Whether the app is in the background.
@MainActor var appAway: Bool { UIApplication.shared.applicationState == .background }

/// Tells the page when the app leaves and returns to the foreground, and holds background time
/// while work that iOS would pause runs. On iOS 26 and later it also holds that work as a continued
/// processing task once the app says what its Live Activity shows (internal-docs/mobile/README.md, "Leaving
/// the app").
@MainActor
final class AppLifecycle {
  /// Hears what to tell the page: "foreground", "background" or "expired".
  var tell: (String) -> Void = { _ in }
  /// Hears that the app can no longer follow the work it described while it is away, so the app's
  /// own Live Activity says so too.
  var onStalled: () -> Void = {}
  /// Hears that the work the app described ended, and whether it was sent, as the continued
  /// processing task ends, so the app's own Live Activity ends with it.
  var onEnded: (Bool) -> Void = { _ in }
  /// Hears each proof step the native prover takes, so the app learns how many each kind streams.
  var onProvedPart: () -> Void = {}
  /// Hears whether iOS holds the work the app described as a continued processing task, which iOS
  /// shows in a Live Activity of its own, so the app's own Live Activity steps aside while it does.
  /// It hears false too once iOS ends the task first or the person stops it, and iOS's card with it.
  var onHeld: (Bool) -> Void = { _ in }
  /// Asks the page to answer, and calls back once it has. WebKit may suspend the web view while the
  /// app is away, even while iOS keeps the app running, and its answer then waits until it runs again.
  var askPage: (@escaping @MainActor () -> Void) -> Void = { answered in answered() }
  /// Has WebKit run the page on in the background while a deposit address waits for its broadcast.
  var keepPage: () -> Void = {}
  /// How long a step may take to follow the native proof while the app is away before the Live
  /// Activities say to open the app.
  static let proofSilence: Duration = .seconds(10)
  /// How long the page may take to answer while the app is away before the Live Activities say to
  /// open the app.
  static let pageSilence: Duration = .seconds(15)
  /// How long the app keeps running once the work it described ended while it is away, so the app's
  /// own Live Activity says how in the Dynamic Island before it ends (`ENDED_HELD_MS` in
  /// src/logic/payment/liveActivityWidget.ts), not until the app next runs.
  static let endedHeld: Duration = .seconds(6)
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
  /// Asks the page to answer while the app is away and the work it described runs.
  private var watching: Task<Void, Never>?
  /// The questions `watching` asked the page, and the last it answered.
  private var asked = 0
  private var answered = 0

  /// NotificationCenter keeps the observers for the process's life, which is the host's.
  init() {
    let center = NotificationCenter.default
    // Before the app is in the background, where WebKit no longer lets a new call keep the page.
    center.addObserver(
      forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.keepPage() }
    }
    center.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated {
        self?.tell("background")
        self?.watchPage()
      }
    }
    center.addObserver(
      forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.returned() }
    }
  }

  private func returned() {
    stopWatching()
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

  /// The work the app described outlives it until the app says how the work ended, which comes
  /// just after. Work the app says nothing more of ends as failed, and with it the continued
  /// processing task and the app's own Live Activity, which runs without the task too.
  func pageWorkEnded() {
    let away = appAway
    BackgroundTask.log.notice("\(WorkLogCopy.pageWorkEnded(away: away), privacy: .public)")
    pageWork?.end()
    pageWork = nil
    guard let described = words else { return }
    Task { @MainActor [weak self] in
      try? await Task.sleep(for: Self.endGrace)
      guard let self, self.words == described, self.pageWork == nil else { return }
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
    if away { watchPage() }
  }

  /// The native prover took one of the proof's steps, which moves iOS's Live Activity bar on.
  func provedPart() {
    backgroundTask?.provedPart()
    onProvedPart()
  }

  /// The native proof ended. A page iOS suspended hears it only once the app returns, so while the
  /// app is away, a step that doesn't follow within `proofSilence` has the Live Activities say to
  /// open the app, which then sends.
  func proofEnded() {
    let away = appAway
    BackgroundTask.log.notice("\(WorkLogCopy.proofEnded(away: away), privacy: .public)")
    guard away, let proving = words else { return }
    Task { @MainActor [weak self] in
      try? await Task.sleep(for: Self.proofSilence)
      guard let self, self.words == proving else { return }
      self.stall(logging: WorkLogCopy.stalled)
    }
  }

  /// While the app is away and the work it described runs, asks the page to answer, and once it
  /// stays silent for `pageSilence` has the Live Activities say to open the app: until then they
  /// would show the step running while nothing runs. A new step asks again.
  private func watchPage() {
    guard words != nil, appAway else { return }
    watching?.cancel()
    watching = Task { @MainActor [weak self] in
      while let self, !Task.isCancelled {
        self.asked += 1
        let question = self.asked
        self.askPage { [weak self] in self?.answered = question }
        try? await Task.sleep(for: Self.pageSilence)
        guard !Task.isCancelled else { return }
        guard self.answered == question else {
          return self.stall(logging: WorkLogCopy.pageSilent)
        }
      }
    }
  }

  private func stopWatching() {
    watching?.cancel()
    watching = nil
  }

  /// The app can no longer follow the work while it is away: the Live Activities say to open it, in
  /// the words the app gave for that, until the next step. `log` says why.
  private func stall(logging log: String) {
    stopWatching()
    guard let running = words, let stalled = running.stalled else { return }
    BackgroundTask.log.notice("\(log, privacy: .public)")
    backgroundTask?.show(
      BackgroundTask.Words(
        title: running.title, subtitle: stalled, done: running.done, total: running.total,
        bar: running.bar, waiting: running.waiting))
    onStalled()
  }

  /// The app says the work it described ended: `succeeded` once it did what it set out to, with
  /// `last`, the words that say so, when it has them. The continued processing task ends with it,
  /// and so does the app's own Live Activity.
  func describedWorkEnded(_ last: BackgroundTask.Words?, succeeded: Bool) {
    stopWatching()
    if words != nil {
      if appAway { holdForEnd() }
      onEnded(succeeded)
    }
    words = nil
    backgroundTask?.end(succeeded: succeeded, saying: last)
    backgroundTask = nil
    askedForBackgroundTask = false
  }

  /// Holds background time for `endedHeld`, which the continued processing task and the page's work
  /// no longer hold. Its expiry tells the page nothing: no work of the page's runs.
  private func holdForEnd() {
    let held = Hold(name: "zk.money ended work") {}
    Task { @MainActor in
      try? await Task.sleep(for: Self.endedHeld)
      held.end()
    }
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
      self?.onHeld(false)
    }
    onHeld(backgroundTask != nil)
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
