import ExpoModulesCore
import UIKit

/// The universal links iOS opens the app with (internal-docs/mobile/README.md, "Links"). Nothing here logs a
/// link. Main thread only.
enum UniversalLinks {
  static let inbox = LinkInbox(now: { ProcessInfo.processInfo.systemUptime })

  /// Opens the link the page answered last in Safari, where the web wallet takes it, and forgets it.
  @MainActor
  static func openInBrowser() {
    guard let url = inbox.toBrowser() else { return }
    UIApplication.shared.open(url)
  }
}

/// Hears the universal links iOS opens the app with. Expo's scene delegate hands the app delegate
/// both a cold start's links and a running app's. A URL on a custom scheme arrives another way,
/// which nothing here handles. React Native's `Linking` hears the same links, and nothing in the
/// app reads them there.
public final class UniversalLinkSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    guard userActivity.activityType == NSUserActivityTypeBrowsingWeb,
      let url = userActivity.webpageURL
    else { return false }
    return UniversalLinks.inbox.receive(url)
  }
}
