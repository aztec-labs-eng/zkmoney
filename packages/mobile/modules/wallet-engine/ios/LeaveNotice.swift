import UserNotifications

/// The notification the app posts when it leaves the foreground while the page proves a
/// transaction that leaving would pause (docs/mobile/README.md, "Leaving the app"). The app's
/// JavaScript arms it, with its words, while the page's operation reads `keep`, and disarms it once
/// leaving loses nothing.
@MainActor
final class LeaveNotice {
  private static let id = "money.zk.leave-notice"
  private var words: (title: String, body: String)?
  private var asked = false

  func arm(title: String, body: String) {
    words = (title, body)
    guard !asked else { return }
    asked = true
    // iOS asks the person once, the first time a transaction could need the notice.
    Task { await Self.askToNotify() }
  }

  func disarm() {
    words = nil
    withdraw()
  }

  /// The app left the foreground: an armed notice goes out at once.
  func appLeft() {
    guard let words else { return }
    let content = UNMutableNotificationContent()
    content.title = words.title
    content.body = words.body
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: Self.id, content: content, trigger: nil))
  }

  /// The app returned, or the page's work ended: a notice already out says nothing true now.
  func withdraw() {
    let center = UNUserNotificationCenter.current()
    center.removePendingNotificationRequests(withIdentifiers: [Self.id])
    center.removeDeliveredNotifications(withIdentifiers: [Self.id])
  }

  private nonisolated static func askToNotify() async {
    let center = UNUserNotificationCenter.current()
    guard await center.notificationSettings().authorizationStatus == .notDetermined else { return }
    _ = try? await center.requestAuthorization(options: [.alert])
  }
}
