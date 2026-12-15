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
  private static let log = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "money.zk.mobile", category: "transfer-check")
  /// Dedicated directory marked excluded from iCloud/iTunes backup before writing files inside.
  private static var dir: URL { .applicationSupportDirectory.appending(path: "transfer-check", directoryHint: .isDirectory) }
  /// The bundle, readable from the first unlock after a restart, and kept out of backups.
  private static var file: URL { dir.appending(path: "bundle") }
  /// The ids of the events a run already posted, stored alongside the bundle out of backups.
  private static var seenFile: URL { dir.appending(path: "seen") }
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
        if hasBundle() { schedule() }
      }
    }
  }

  /// Saves the bundle the page sent, and asks once to post notifications.
  @MainActor static func save(_ bundle: String) throws {
    try write(bundle)
    try? FileManager.default.removeItem(at: legacyFile)
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    log.notice("[foreground] bundle saved: \(senders(bundle)) senders")
  }

  private static func ensureDir() throws {
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var url = dir
    try url.setResourceValues(values)
  }

  private static func write(_ bundle: String) throws {
    try ensureDir()
    try Data(bundle.utf8).write(
      to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  private static func hasBundle() -> Bool {
    FileManager.default.fileExists(atPath: file.path)
  }

  private static func readSeen() -> Set<String> {
    guard let data = try? Data(contentsOf: seenFile),
      let ids = try? JSONSerialization.jsonObject(with: data) as? [String]
    else { return [] }
    return Set(ids)
  }

  private static func writeSeen(_ ids: Set<String>) {
    try? ensureDir()
    guard let data = try? JSONSerialization.data(withJSONObject: Array(ids)) else { return }
    try? data.write(
      to: seenFile, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  private static func senders(_ bundle: String) -> Int {
    let object = try? JSONSerialization.jsonObject(with: Data(bundle.utf8)) as? [String: Any]
    return (object?["senders"] as? [Any])?.count ?? 0
  }

  @MainActor static func delete() {
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
    try? FileManager.default.removeItem(at: file)
    try? FileManager.default.removeItem(at: seenFile)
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
    step("\(trigger) started, \(footprint())", since: started)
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
    step("\(outcome), \(footprint())", since: run.started)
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

  /// Runs the blocking Rust FFI call off Swift's cooperative thread pool.
  private static func runCheckOffPool(_ bundleJson: String) async throws -> String {
    try await withCheckedThrowingContinuation { continuation in
      DispatchQueue.global(qos: .utility).async {
        do {
          continuation.resume(returning: try checkTransfers(bundleJson: bundleJson))
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }

  /// Runs the check and posts its new events. Returns the outcome to log, and `.newData` only when
  /// it found an event that no earlier run posted.
  private static func check(since started: Date) async -> (String, UIBackgroundFetchResult) {
    // Atomically snapshot the bundle, read seen ids, and schedule the next run on MainActor so
    // delete() cannot land between reading the bundle and scheduling.
    let initial: (String, Set<String>)? = await MainActor.run {
      guard let text = try? String(contentsOf: file, encoding: .utf8) else { return nil }
      schedule()
      return (text, readSeen())
    }
    guard let (text, initialSeen) = initial else {
      return ("skipped: no bundle; open the account in the app first", .noData)
    }
    var seen = initialSeen
    var answer: UIBackgroundFetchResult = .noData
    do {
      let found = try await runCheckOffPool(text)
      guard !Task.isCancelled else { return ("expired", .failed) }
      let result = try JSONSerialization.jsonObject(with: Data(found.utf8)) as? [String: Any] ?? [:]
      let events = result["events"] as? [[String: Any]] ?? []
      let kinds = events.map { $0["kind"] as? String ?? "?" }
      step(
        "check done: \(events.count) events (\(kinds.joined(separator: ", "))) from \(senders(text)) senders",
        since: started)
      if let reason = result["l1Error"] as? String {
        stepPrivate("L1 check failed: \(reason)", since: started)
      }
      let center = UNUserNotificationCenter.current()
      let allowed = await center.notificationSettings().authorizationStatus == .authorized
      for event in events {
        guard !Task.isCancelled else { return ("expired", .failed) }
        // Sign-out or account switch deletes or replaces the bundle while the check runs.
        let unchanged = await MainActor.run {
          (try? String(contentsOf: file, encoding: .utf8)) == text
        }
        guard unchanged else { break }
        guard let id = event["id"] as? String, let title = event["title"] as? String,
          let body = event["description"] as? String
        else { continue }
        guard !seen.contains(id) else { continue }
        answer = .newData
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        // `add` throws when the app's notifications are off.
        if allowed {
          try await center.add(
            UNNotificationRequest(identifier: "transfer-check:\(id)", content: content, trigger: nil))
          step("notification posted", since: started)
        } else {
          step("notification not shown: the app's notifications are off", since: started)
        }
        let nextSeen = seen.union([id])
        let stillUnchanged = await MainActor.run { () -> Bool in
          guard (try? String(contentsOf: file, encoding: .utf8)) == text else { return false }
          writeSeen(nextSeen)
          return true
        }
        guard stillUnchanged else { break }
        seen = nextSeen
      }
      guard !Task.isCancelled else { return ("expired", .failed) }
      // After the posts, so a run that stops before them finds the same events again. Only over the
      // bundle this run read: the page may have saved a new one, or sign-out deleted it. On the main
      // actor, where `save` and `delete` run, so neither lands between the compare and the write.
      if let moved = result["bundle"] {
        let data = try JSONSerialization.data(withJSONObject: moved)
        try await MainActor.run {
          if (try? String(contentsOf: file, encoding: .utf8)) == text {
            try write(String(decoding: data, as: UTF8.self))
          }
        }
      }
      return ("check finished", answer)
    } catch {
      stepPrivate("failed: \(error)", since: started)
      return ("failed", .failed)
    }
  }

  private static func step(_ text: String, since started: Date) {
    let ms = Int(Date().timeIntervalSince(started) * 1000)
    log.notice("[transfer-check] \(text, privacy: .public) at \(ms) ms")
  }

  private static func stepPrivate(_ text: String, since started: Date) {
    let ms = Int(Date().timeIntervalSince(started) * 1000)
    log.notice("[transfer-check] \(text, privacy: .private) at \(ms) ms")
  }

  /// The app's memory as iOS counts it against its limit: now, and the most since it started.
  private static func footprint() -> String {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(
      MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let result = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    guard result == KERN_SUCCESS else { return "memory unknown" }
    return "memory \(info.phys_footprint >> 20) MB, peak \(info.ledger_phys_footprint_peak >> 20) MB"
  }
}
