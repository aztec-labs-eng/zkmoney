import Foundation

/// The link the phone opened the app with, held for the wallet page (internal-docs/mobile/README.md,
/// "Links"). A paylink's fragment is a bearer secret, so a link goes from here to the page or to
/// Safari, and never to JavaScript or a log. It holds the link that arrived last until the page
/// answers it, and then the link the page answered until the app is done with it, so a page that iOS
/// reloaded gets it again. It mirrors `LinkInbox.kt` on Android, and takes the clock as an argument,
/// so tests drive it.
/// Main thread only.
final class LinkInbox {
  /// How long the link the app handed to Safari stays one it drops, in seconds.
  static let bounce: TimeInterval = 5

  /// Hears that a link arrived. The links module sets it once JavaScript listens.
  var onLink: () -> Void = {}
  /// Seconds on a clock that only goes forward.
  private let now: () -> TimeInterval
  /// The link that arrived last, which the page has not answered yet.
  private var pending: URL?
  /// The link the page answered last, until the app is done with it.
  private var current: URL?
  /// The link the app last handed to Safari, and when.
  private var sent: (url: URL, at: TimeInterval)?

  init(now: @escaping () -> TimeInterval) {
    self.now = now
  }

  /// Holds `url` when it is an https link on zk.money. iOS opens the app only with links on the
  /// hosts its entitlement names; this keeps any other URL out all the same.
  func receive(_ url: URL) -> Bool {
    guard url.scheme == "https", let host = url.host?.lowercased(),
      host == "zk.money" || host.hasSuffix(".zk.money")
    else { return false }
    // Should Safari hand the app its own link back, opening it again would loop.
    if let sent, sent.url == url, now() - sent.at < Self.bounce { return false }
    pending = url
    onLink()
    return true
  }

  /// The link to hand the page: the one that arrived last, else the one it answered. Nil when none.
  func next() -> URL? {
    pending ?? current
  }

  /// The page answered `url`, which is now the current link. False when a newer link arrived while
  /// the page read it, or the app was done with it since: the answer is out of date.
  func answered(_ url: URL) -> Bool {
    if pending == url {
      pending = nil
      current = url
      return true
    }
    return pending == nil && current == url
  }

  /// The app is done with the current link: the person closed it, or its claim settled.
  func done() {
    current = nil
  }

  /// The current link, for Safari, which the app then forgets. Nil when none.
  func toBrowser() -> URL? {
    guard let url = current else { return nil }
    current = nil
    sent = (url, now())
    return url
  }
}
