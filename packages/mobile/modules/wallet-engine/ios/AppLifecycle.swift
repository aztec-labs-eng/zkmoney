import UIKit

/// Tells the page when the app leaves and returns to the foreground, and holds background time
/// while work that iOS would pause runs (docs/mobile/README.md, "Leaving the app").
@MainActor
final class AppLifecycle {
  /// Hears what to tell the page: "foreground", "background" or "expired".
  var tell: (String) -> Void = { _ in }
  /// Posted when the app leaves while the page's operation would pause with it.
  let notice = LeaveNotice()
  /// The page's work, from its "start" to its "end".
  private var pageWork: Hold?
  /// Whether the page that loaded last has heard where the app is.
  private var told = false

  /// NotificationCenter keeps the observers for the process's life, which is the host's.
  init() {
    let center = NotificationCenter.default
    center.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated {
        self?.notice.appLeft()
        self?.tell("background")
      }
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
    notice.withdraw()
    tell("foreground")
  }

  /// The page posted a state, so its entry is on `window`. The first since it loaded hears where
  /// the app is: a page that loads in the background would poll otherwise.
  func pagePosted() {
    guard !told else { return }
    told = true
    tell(UIApplication.shared.applicationState == .background ? "background" : "foreground")
  }

  func pageWorkStarted() {
    if pageWork == nil { pageWork = hold("zk.money page work") }
  }

  /// The page needs no more time, so leaving loses nothing: a notice that went out is withdrawn.
  func pageWorkEnded() {
    pageWork?.end()
    pageWork = nil
    notice.withdraw()
  }

  /// The page loaded again, or its process ended: its work went with it.
  func pageReplaced() {
    pageWorkEnded()
    notice.disarm()
    told = false
  }

  /// Holds background time for `name` until the hold ends, or until iOS ends it, which the page
  /// hears as "expired".
  func hold(_ name: String) -> Hold {
    Hold(name: name) { [weak self] in self?.tell("expired") }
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
