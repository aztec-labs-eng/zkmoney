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
 */

/// Registers the task while the app launches, as iOS requires.
public final class TransferCheckAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    TransferCheck.register()
    return true
  }
}

enum TransferCheck {
  private static let identifier = "\(Bundle.main.bundleIdentifier ?? "money.zk.mobile").transfer-check"
  private static let log = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "money.zk.mobile", category: "transfer-check")
  /// Dedicated directory marked excluded from iCloud/iTunes backup before writing files inside.
  private static var dir: URL { .applicationSupportDirectory.appending(path: "transfer-check", directoryHint: .isDirectory) }
  /// The sealed bundle (TransferCheckSeal.swift), readable from the first unlock after a restart,
  /// and kept out of backups.
  private static var file: URL { dir.appending(path: "bundle") }
  /// The ids of the events a run already posted, stored alongside the bundle out of backups.
  private static var seenFile: URL { dir.appending(path: "seen") }
  /// Legacy single-file path from earlier builds, cleaned up on save/delete.
  private static var legacyFile: URL { .applicationSupportDirectory.appending(path: "transfer-check-bundle") }
  /// The run iOS is waiting on, so a run ends once whether it finishes or expires.
  @MainActor private static var running: BGTask?
  /// The active work task, cancelled if iOS expires the background run.
  @MainActor private static var work: Task<Void, Never>?
  /// How many times `delete` ran. A run compares it, since another account's bundle may be stored by
  /// the time a post finishes.
  @MainActor private static var deletes = 0
  /// Where Settings' "Check for payments" pace is kept.
  private static let everyKey = "transferCheckTest.everyMinutes"
  private static let defaultEvery = 60

  /// How long after a run starts, or the app leaves the screen with no sooner run booked, to ask iOS
  /// for the next run, in minutes, as Settings picked.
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
        scheduleUnlessSooner()
      }
    }
  }

  /// Saves the bundle the page sent. An account's first bundle may land after the app left the
  /// screen, when there was nothing to book a run for.
  @MainActor static func save(_ bundle: String) throws {
    try write(bundle)
    try? FileManager.default.removeItem(at: legacyFile)
    log.notice("[foreground] bundle saved: \(senders(bundle)) senders")
    if appAway { scheduleUnlessSooner() }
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
    try TransferCheckSeal.seal(bundle).write(
      to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  /// The bundle, or nil when there is none. It throws when it does not open. A run reads on the main
  /// actor, so no `save` or `delete` lands between a read and what the run does with it.
  @MainActor private static func read() throws -> String? {
    guard hasBundle() else { return nil }
    do {
      return try TransferCheckSeal.open(Data(contentsOf: file))
    } catch let error as NSError {
      log.error("bundle not opened: \(error.domain, privacy: .public) \(error.code)")
      throw error
    }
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

  /// Whether iOS lets the app post notifications. It waits for the answer, which iOS gives on a
  /// queue of its own, so Settings' switch reads it at once.
  static func canNotify() -> Bool {
    let answered = DispatchSemaphore(value: 0)
    nonisolated(unsafe) var allowed = false
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      allowed = settings.authorizationStatus == .authorized
      answered.signal()
    }
    answered.wait()
    return allowed
  }

  /// Asks the person to let the app post notifications the first time, which is the only time iOS
  /// asks. After that it opens the app's notification settings, where only the person changes it.
  @MainActor static func changeNotifying() async {
    let center = UNUserNotificationCenter.current()
    if await center.notificationSettings().authorizationStatus == .notDetermined {
      _ = try? await center.requestAuthorization(options: [.alert, .sound])
    } else if let settings = URL(string: UIApplication.openNotificationSettingsURLString) {
      await UIApplication.shared.open(settings)
    }
  }

  /// Clears the payments shown on the phone. The task posts every notification the app has.
  private static func clearNotices() {
    let center = UNUserNotificationCenter.current()
    center.removeAllPendingNotificationRequests()
    center.removeAllDeliveredNotifications()
  }

  /// Cancels the task, deletes the bundle, its key and the seen ids, and clears the payments shown,
  /// so sign-out leaves nothing of the account behind. It also runs when the phone forgets the
  /// account that Face ID opens, and the page's next sync saves a new bundle.
  @MainActor static func delete() {
    deletes += 1
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
    // First, so a file whose delete fails stays unreadable.
    try? TransferCheckSeal.forget()
    try? FileManager.default.removeItem(at: file)
    try? FileManager.default.removeItem(at: seenFile)
    try? FileManager.default.removeItem(at: legacyFile)
    // Remove legacy UserDefaults key if present from an earlier build.
    UserDefaults.standard.removeObject(forKey: "transferCheckTest.seen")
    clearNotices()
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

  /// Books a run while a bundle is stored. A run already booked to come no later stays, so visits to
  /// the app don't delay it. iOS answers what is booked on a queue of its own, so the app holds
  /// background time until then.
  @MainActor private static func scheduleUnlessSooner() {
    guard hasBundle() else { return }
    let held = AppLifecycle.Hold(name: "zk.money payment check") {}
    BGTaskScheduler.shared.getPendingTaskRequests { requests in
      let next = Date(timeIntervalSinceNow: TimeInterval(every) * 60)
      let sooner = requests.contains {
        $0.identifier == identifier && ($0.earliestBeginDate ?? .distantPast) <= next
      }
      Task { @MainActor in
        // Sign-out may have deleted the bundle meanwhile.
        if !sooner, hasBundle() { schedule() }
        held.end()
      }
    }
  }

  @MainActor private static func run(_ task: BGTask) {
    running = task
    let started = Date()
    step("task started, \(footprint())", since: started)
    // iOS may call expirationHandler on a queue of its own.
    task.expirationHandler = {
      Task { @MainActor in
        guard running === task else { return }
        work?.cancel()
        end(task, "expired", success: false, since: started)
      }
    }
    work = Task { @MainActor in
      let (outcome, success) = await check(since: started)
      end(task, outcome, success: success, since: started)
    }
  }

  @MainActor private static func end(
    _ task: BGTask, _ outcome: String, success: Bool, since started: Date
  ) {
    guard running === task else { return }
    running = nil
    work = nil
    step("\(outcome), \(footprint())", since: started)
    task.setTaskCompleted(success: success)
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

  private static func check(since started: Date) async -> (String, Bool) {
    // With nothing to show, the run asks the node nothing and books no next one: the app's next
    // leave does.
    let center = UNUserNotificationCenter.current()
    guard await center.notificationSettings().authorizationStatus == .authorized else {
      return ("skipped: the app's notifications are off", true)
    }
    do {
      // Atomically schedule the next run, snapshot the bundle and read seen ids on MainActor so
      // delete() cannot land between them. Scheduled first, so a bundle that does not open now is
      // tried again.
      let initial = try await MainActor.run { () -> (String, Set<String>, Int)? in
        guard hasBundle() else { return nil }
        schedule()
        return try read().map { ($0, readSeen(), deletes) }
      }
      guard let (text, initialSeen, initialDeletes) = initial else {
        return ("skipped: no bundle; open the account in the app first", true)
      }
      var seen = initialSeen
      let found = try await runCheckOffPool(text)
      guard !Task.isCancelled else { return ("expired", false) }
      let result = try JSONSerialization.jsonObject(with: Data(found.utf8)) as? [String: Any] ?? [:]
      let events = result["events"] as? [[String: Any]] ?? []
      let kinds = events.map { $0["kind"] as? String ?? "?" }
      step(
        "check done: \(events.count) events (\(kinds.joined(separator: ", "))) from \(senders(text)) senders",
        since: started)
      if let reason = result["l1Error"] as? String {
        stepPrivate("L1 check failed: \(reason)", since: started)
      }
      for event in events {
        guard !Task.isCancelled else { return ("expired", false) }
        // Sign-out or account switch deletes or replaces the bundle while the check runs.
        // A read that throws ends the run before the bundle moves, so the next run finds the rest.
        let unchanged = try await MainActor.run { try deletes == initialDeletes && read() == text }
        guard unchanged else { break }
        guard let id = event["id"] as? String, let title = event["title"] as? String,
          let body = event["description"] as? String
        else { continue }
        guard !seen.contains(id) else { continue }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let notice = "transfer-check:\(id)"
        // Throws once the person turns the app's notifications off, so the next run finds it again.
        try await center.add(UNNotificationRequest(identifier: notice, content: content, trigger: nil))
        step("notification posted", since: started)
        let nextSeen = seen.union([id])
        let stillUnchanged = try await MainActor.run { () -> Bool in
          guard deletes == initialDeletes else {
            // A sign-out during the post cleared the others before this one showed. Another
            // account may be open by now, so its seen ids and notifications stay as they are.
            center.removePendingNotificationRequests(withIdentifiers: [notice])
            center.removeDeliveredNotifications(withIdentifiers: [notice])
            return false
          }
          // Before the read, so no run posts it again, whatever the read finds.
          writeSeen(nextSeen)
          return try read() == text
        }
        guard stillUnchanged else { break }
        seen = nextSeen
      }
      guard !Task.isCancelled else { return ("expired", false) }
      // After the posts, so a run that stops before them finds the same events again. Only over the
      // bundle this run read: the page may have saved a new one, or sign-out deleted it. On the main
      // actor, where `save` and `delete` run, so neither lands between the compare and the write.
      if let moved = result["bundle"] {
        let data = try JSONSerialization.data(withJSONObject: moved)
        try await MainActor.run {
          if try deletes == initialDeletes && read() == text {
            try write(String(decoding: data, as: UTF8.self))
          }
        }
      }
      return ("check finished", true)
    } catch {
      stepPrivate("failed: \(error)", since: started)
      return ("failed", false)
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
