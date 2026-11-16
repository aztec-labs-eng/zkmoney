import ExpoModulesCore
import UIKit

/// The universal link the app was last opened with. A paylink's fragment is a bearer secret, so
/// the link goes from here to the wallet page, or to Safari, and never to JavaScript or a log.
@MainActor
enum LinkInbox {
  /// Hears that a link arrived. The links module sets it once JavaScript listens.
  static var onLink: () -> Void = {}
  /// The link the page has not read yet.
  private static var held: URL?
  /// The link the page read last, which the web wallet takes when the app has no screen for it.
  private static var opened: URL?
  /// The link the app last handed to Safari, and when.
  private static var toBrowser: (url: URL, at: Date)?

  /// Holds `url` when it is an https link on zk.money. iOS only opens the app with links on the
  /// hosts its entitlement names; this keeps any other URL out all the same.
  static func receive(_ url: URL) -> Bool {
    guard url.scheme == "https", let host = url.host()?.lowercased(),
      host == "zk.money" || host.hasSuffix(".zk.money")
    else { return false }
    // iOS is reported to open an app's own universal link in Safari. Should it hand one back
    // instead, opening it again would loop.
    if let sent = toBrowser, sent.url == url, Date().timeIntervalSince(sent.at) < 5 { return false }
    held = url
    onLink()
    return true
  }

  /// The link the page has not read, which becomes the one it read last. Nil when none waits.
  static func take() -> URL? {
    guard let url = held else { return nil }
    held = nil
    opened = url
    return url
  }

  /// Opens the link the page read last in Safari, where the web wallet takes it.
  static func openInBrowser() {
    guard let url = opened else { return }
    opened = nil
    toBrowser = (url, Date())
    UIApplication.shared.open(url)
  }
}

/// Hears the universal links iOS opens the app with. Expo's scene delegate hands the app delegate
/// both a cold start's links and a running app's. A URL on a custom scheme arrives another way,
/// which nothing here handles.
public final class UniversalLinkSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    guard userActivity.activityType == NSUserActivityTypeBrowsingWeb,
      let url = userActivity.webpageURL
    else { return false }
    return LinkInbox.receive(url)
  }
}
