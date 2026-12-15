import Foundation
import UserNotifications

/*
 * TEST ONLY (branch test/transfer-check-ios-nse). The notification service extension that
 * withTransferCheckService.js adds to a build that names a push server. iOS runs it, apart from the
 * app, for each alert push the push server sends with PUSH_KIND=alert. It runs the transfer check
 * and rewrites the server's placeholder, as packages/mobile/transfer-check/README.md describes.
 */
final class NotificationService: UNNotificationServiceExtension {
  /// Hands iOS the notification to show. Nil once called, so it runs once. Main thread only.
  private var deliver: ((UNNotificationContent) -> Void)?
  /// What to show if the run stops early: the push as it came, or the first payment it found.
  private var best: UNNotificationContent?
  /// Whether `best` holds a payment.
  private var shown = false
  private var work: Task<Void, Never>?
  private var started = Date()

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    guard request.content.userInfo["transfer-check"] != nil else {
      return contentHandler(request.content)
    }
    DispatchQueue.main.async { [self] in
      MainActor.assumeIsolated {
        deliver = contentHandler
        best = request.content
        started = Date()
        TransferCheckRun.step("alert push started, \(TransferCheckRun.footprint())", since: started)
        work = Task { await run(request.content) }
      }
    }
  }

  @MainActor private func run(_ placeholder: UNNotificationContent) async {
    guard let content = placeholder.mutableCopy() as? UNMutableNotificationContent else { return }
    let center = UNUserNotificationCenter.current()
    let (outcome, found) = await TransferCheckRun.check(since: started) { id, title, body in
      // After expiry iOS has its answer, so the run stops before it marks this payment seen.
      try Task.checkCancellation()
      // The first payment takes the placeholder's place. Each other one gets its own notification.
      guard shown else {
        content.title = title
        content.body = body
        content.interruptionLevel = .active
        shown = true
        best = content
        return
      }
      let extra = UNMutableNotificationContent()
      extra.title = title
      extra.body = body
      extra.sound = .default
      try await center.add(
        UNNotificationRequest(identifier: "transfer-check:\(id)", content: extra, trigger: nil))
    }
    guard !Task.isCancelled else { return }
    if shown {
      finish(content, "\(outcome): payment shown, active")
    } else if found == false {
      content.interruptionLevel = .passive
      content.sound = nil
      finish(content, "\(outcome): nothing new, passive")
    } else {
      finish(placeholder, "\(outcome): placeholder kept")
    }
  }

  /// iOS calls this about 30 s after `didReceive`, and shows the push as it came if nothing
  /// answers in time.
  override func serviceExtensionTimeWillExpire() {
    DispatchQueue.main.async { [self] in
      MainActor.assumeIsolated {
        work?.cancel()
        guard let best else { return }
        finish(best, shown ? "expired: payment shown, active" : "expired: placeholder kept")
      }
    }
  }

  @MainActor private func finish(_ content: UNNotificationContent, _ outcome: String) {
    guard let deliver else { return }
    self.deliver = nil
    TransferCheckRun.step("\(outcome), \(TransferCheckRun.footprint())", since: started)
    deliver(content)
  }
}
