import BackgroundTasks
import ExpoModulesCore
import Foundation
import OSLog
import UIKit
import UserNotifications

/*
 * TEST ONLY (branch test/transfer-check-ios, in development). Transfer-check mode on iOS: a background
 * app refresh task with no page and no PXE. The Rust library in packages/mobile/transfer-check reads
 * the check bundle the page saved after its last sync, asks the node for each sender's next tags and
 * L1 for the account's deposits and withdrawals, and returns what is new, which the task posts as
 * notifications. It also returns the bundle moved past them, which the task keeps for its next run
 * until the page saves a new one.
 *
 * packages/mobile/transfer-check/README.md, "Run it in the iOS app", says how to start a run at once.
 *
 * TEST ONLY (branch test/transfer-check-ios-push). A silent push from packages/mobile/transfer-check's
 * push server also starts a check, once the person turns it on in Settings, in a build that names
 * the server (app.config.ts). The README's "Wake the app with a silent push" says how to run it.
 *
 * TEST ONLY (branch test/transfer-check-ios-nse). The run itself lives in TransferCheckRun.swift,
 * which the app's notification service extension (TransferCheckService) shares.
 */

/// Registers the task while the app launches, as iOS requires, and runs a check for a silent push.
public final class TransferCheckAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    TransferCheck.register()
    // Apple asks for this at each launch: the token can change. Silent pushes need no permission.
    if TransferCheck.pushOn == true { application.registerForRemoteNotifications() }
    return true
  }

  public func application(
    _ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
  ) {
    TransferCheck.sendPushToken(deviceToken)
  }

  public func application(
    _ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error
  ) {
    TransferCheck.pushTokenFailed(error)
  }

  public func application(
    _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    TransferCheck.wake(done: completionHandler)
  }
}

enum TransferCheck {
  private static let identifier = "\(Bundle.main.bundleIdentifier ?? "money.zk.mobile").transfer-check"
  private static let log = TransferCheckRun.log
  /// Legacy single-file path from earlier builds, cleaned up on save/delete.
  private static var legacyFile: URL { .applicationSupportDirectory.appending(path: "transfer-check-bundle") }
  /// The run in progress, so a run ends once whether it finishes or expires, and a trigger that
  /// comes while it runs starts none. `done` tells iOS the run ended, and whether it found
  /// anything. A run that iOS expired ends at once, though its Rust call may still finish.
  @MainActor private static var running:
    (id: UUID, started: Date, done: (UIBackgroundFetchResult) -> Void)?
  /// The active work task, cancelled if iOS expires the background run.
  @MainActor private static var work: Task<Void, Never>?
  /// Where Settings' "Check for payments" pace is kept.
  private static let everyKey = "transferCheckTest.everyMinutes"
  private static let defaultEvery = 60

  /// How long after a run starts, or the app leaves the screen, to ask iOS for the next run, in
  /// minutes, as Settings picked.
  static var every: Int {
    get { (UserDefaults.standard.object(forKey: everyKey) as? Int) ?? defaultEvery }
    set { UserDefaults.standard.set(newValue, forKey: everyKey) }
  }

  static func register() {
    BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
      MainActor.assumeIsolated { run(task) }
    }
    NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { _ in
      MainActor.assumeIsolated {
        if TransferCheckRun.hasBundle() { schedule() }
      }
    }
  }

  /// Saves the bundle the page sent, and asks once to post notifications.
  @MainActor static func save(_ bundle: String) throws {
    try TransferCheckRun.write(bundle)
    try? FileManager.default.removeItem(at: legacyFile)
    TransferCheckRun.removeOld()
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    log.notice("[foreground] bundle saved: \(TransferCheckRun.senders(bundle)) senders")
  }

  @MainActor static func delete() {
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
    TransferCheckRun.delete()
    try? FileManager.default.removeItem(at: legacyFile)
    // Remove legacy UserDefaults key if present from an earlier build.
    UserDefaults.standard.removeObject(forKey: "transferCheckTest.seen")
  }

  /// Asks iOS for the next run `every` minutes from now, replacing any earlier request. iOS often
  /// starts it hours later.
  private static func schedule() {
    let request = BGAppRefreshTaskRequest(identifier: identifier)
    request.earliestBeginDate = Date(timeIntervalSinceNow: TimeInterval(every) * 60)
    do {
      try BGTaskScheduler.shared.submit(request)
      log.notice("[background] task scheduled")
    } catch {
      log.error("[background] task not scheduled: \(String(describing: error), privacy: .public)")
    }
  }

  @MainActor private static func run(_ task: BGTask) {
    guard let id = start("task", done: { task.setTaskCompleted(success: $0 != .failed) }) else {
      return
    }
    // iOS may call expirationHandler on a queue of its own.
    task.expirationHandler = {
      Task { @MainActor in
        guard running?.id == id else { return }
        work?.cancel()
        end(id, "expired", result: .failed)
      }
    }
  }

  /// Runs a check for a silent push while the app is away. `done` gets what it found, which iOS
  /// weighs when it budgets later pushes.
  @MainActor static func wake(done: @escaping (UIBackgroundFetchResult) -> Void) {
    // iOS calls this in front of the app too, where the page syncs and iOS shows no notification.
    guard appAway else { return done(.noData) }
    // ponytail: iOS gives a push about 30 s and no expiration call, and ends an app that overruns.
    // The measured checks took under half a second. Add a timer that cancels `work` if that grows.
    start("push", done: done)
  }

  /// Starts a check unless one is running. Returns the run's id, or nil when it starts none and
  /// tells iOS so.
  @discardableResult
  @MainActor private static func start(
    _ trigger: String, done: @escaping (UIBackgroundFetchResult) -> Void
  ) -> UUID? {
    guard running == nil else {
      log.notice("[transfer-check] \(trigger, privacy: .public) skipped: a check is running")
      done(.noData)
      return nil
    }
    let id = UUID()
    let started = Date()
    running = (id, started, done)
    TransferCheckRun.step("\(trigger) started, \(TransferCheckRun.footprint())", since: started)
    // `delete` cancels this request and runs on the main actor too, so none outlives a sign-out.
    if TransferCheckRun.hasBundle() { schedule() }
    work = Task { @MainActor in
      let (outcome, result) = await check(since: started)
      end(id, outcome, result: result)
    }
    return id
  }

  @MainActor private static func end(
    _ id: UUID, _ outcome: String, result: UIBackgroundFetchResult
  ) {
    guard let run = running, run.id == id else { return }
    running = nil
    work = nil
    TransferCheckRun.step("\(outcome), \(TransferCheckRun.footprint())", since: run.started)
    run.done(result)
  }

  /// The push server's address, which the build takes from TRANSFER_CHECK_PUSH_SERVER.
  static let pushServer = (Bundle.main.object(forInfoDictionaryKey: "TransferCheckPushServer")
    as? String).flatMap { URL(string: $0) }
  private static let pushKey = "transferCheck.push"
  /// Whether the person turned on Settings' switch for silent pushes. Nil in a build that names no
  /// push server, which shows no switch.
  static var pushOn: Bool? { pushServer == nil ? nil : UserDefaults.standard.bool(forKey: pushKey) }

  /// Turns the pushes off as the account leaves the iPhone, so the next account turns them on for
  /// itself. Not on `delete()`, which a sign-in also calls while Face ID unlock is off.
  @MainActor static func forgetPush() {
    if pushOn == true { setPush(false) }
  }

  /// Settings' switch: registers this iPhone with the push server, or stops its pushes.
  @MainActor static func setPush(_ on: Bool) {
    UserDefaults.standard.set(on, forKey: pushKey)
    if on {
      UIApplication.shared.registerForRemoteNotifications()
      // The check notifies only with this permission, which a page's first bundle also asks for.
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    } else {
      // APNs then delivers no push to the app, and refuses the token, which the server then drops.
      UIApplication.shared.unregisterForRemoteNotifications()
    }
  }

  /// Gives the push server this iPhone's APNs token. The server learns no account.
  static func sendPushToken(_ token: Data) {
    guard let server = pushServer else { return }
    var request = URLRequest(url: server.appending(path: "register"))
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try? JSONSerialization.data(withJSONObject: [
      "token": token.map { String(format: "%02x", $0) }.joined()
    ])
    URLSession.shared.dataTask(with: request) { _, response, error in
      let status = (response as? HTTPURLResponse)?.statusCode
      if status == 204 {
        log.notice("[push] token registered")
      } else {
        log.error(
          "[push] token not registered: \(status.map(String.init) ?? String(describing: error), privacy: .public)"
        )
      }
    }.resume()
  }

  static func pushTokenFailed(_ error: Error) {
    log.error("[push] no APNs token: \(String(describing: error), privacy: .public)")
  }

  /// Runs the check and posts its new events as notifications. Returns the outcome to log, and
  /// `.newData` only when it found an event that no earlier run posted.
  private static func check(since started: Date) async -> (String, UIBackgroundFetchResult) {
    let center = UNUserNotificationCenter.current()
    // `add` throws when the app's notifications are off.
    let allowed = await center.notificationSettings().authorizationStatus == .authorized
    let (outcome, found) = await TransferCheckRun.check(since: started) { id, title, body in
      let content = UNMutableNotificationContent()
      content.title = title
      content.body = body
      content.sound = .default
      if allowed {
        try await center.add(
          UNNotificationRequest(identifier: "transfer-check:\(id)", content: content, trigger: nil))
        TransferCheckRun.step("notification posted", since: started)
      } else {
        TransferCheckRun.step(
          "notification not shown: the app's notifications are off", since: started)
      }
    }
    return (outcome, found.map { $0 ? .newData : .noData } ?? .failed)
  }
}
