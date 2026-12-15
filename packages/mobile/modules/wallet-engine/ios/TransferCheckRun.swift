import Foundation
import OSLog
import UserNotifications

/*
 * TEST ONLY (branch test/transfer-check-ios-nse). The transfer-check run that the app
 * (TransferCheck.swift) and its notification service extension (TransferCheckService) share: the
 * check bundle and seen ids in the App Group, one run of the Rust check, and the log lines. It
 * imports no Expo or app-only API, so the extension compiles it too.
 */

enum TransferCheckRun {
  static let log = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "money.zk.mobile", category: "transfer-check")
  /// The directory the bundle and seen ids live in, kept out of backups. It is in the App Group
  /// that the app and its extensions share: expo-widgets names the group in the app's Info.plist,
  /// and withTransferCheckService.js in the extension's.
  private static let dir: URL = {
    let group = Bundle.main.object(forInfoDictionaryKey: "ExpoWidgetsAppGroupIdentifier") as? String
    let shared = group.flatMap {
      FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0)
    }
    if shared == nil {
      log.error("[transfer-check] no App Group container: storage is this process's own")
    }
    return (shared ?? .applicationSupportDirectory)
      .appending(path: "transfer-check", directoryHint: .isDirectory)
  }()
  /// The app's Application Support copy of the bundle and seen ids, which `removeOld` deletes.
  private static let oldDir = URL.applicationSupportDirectory.appending(
    path: "transfer-check", directoryHint: .isDirectory)
  /// The bundle, readable from the first unlock after a restart.
  private static let file = dir.appending(path: "bundle")
  /// The ids of the events a run already posted.
  private static let seenFile = dir.appending(path: "seen")

  private static func ensureDir() throws {
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var url = dir
    try url.setResourceValues(values)
  }

  static func write(_ bundle: String) throws {
    try ensureDir()
    try Data(bundle.utf8).write(
      to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  static func hasBundle() -> Bool {
    FileManager.default.fileExists(atPath: file.path)
  }

  /// Deletes the bundle and seen ids, and the app's Application Support copy.
  static func delete() {
    try? FileManager.default.removeItem(at: file)
    try? FileManager.default.removeItem(at: seenFile)
    removeOld()
  }

  /// Deletes the app's Application Support copy, unless the App Group is missing and it is `dir`.
  static func removeOld() {
    if oldDir.standardizedFileURL != dir.standardizedFileURL {
      try? FileManager.default.removeItem(at: oldDir)
    }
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

  static func senders(_ bundle: String) -> Int {
    let object = try? JSONSerialization.jsonObject(with: Data(bundle.utf8)) as? [String: Any]
    return (object?["senders"] as? [Any])?.count ?? 0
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

  /// Runs the check over the saved bundle. `post` shows each event that no earlier run showed,
  /// which the run then marks seen. Returns the outcome to log, and whether the run found such an
  /// event: nil when it failed or was cancelled.
  ///
  /// ponytail: the main actor orders reads and writes within one process only. When the app and
  /// its extension run at once, both can show the same payment, a page save can be overwritten by
  /// the bundle the other run moved, and a sign-out between the extension's compare and write
  /// leaves the bundle behind, so background checks go on for that account until the next sign-in.
  /// A file lock in the App Group would order them.
  static func check(
    since started: Date,
    post: (_ id: String, _ title: String, _ body: String) async throws -> Void
  ) async -> (String, Bool?) {
    let initial: (String, Set<String>)? = await MainActor.run {
      guard let text = try? String(contentsOf: file, encoding: .utf8) else { return nil }
      return (text, readSeen())
    }
    guard let (text, initialSeen) = initial else {
      return ("skipped: no bundle; open the account in the app first", false)
    }
    var seen = initialSeen
    var found = false
    do {
      let output = try await runCheckOffPool(text)
      guard !Task.isCancelled else { return ("expired", nil) }
      let result = try JSONSerialization.jsonObject(with: Data(output.utf8)) as? [String: Any] ?? [:]
      let events = result["events"] as? [[String: Any]] ?? []
      let kinds = events.map { $0["kind"] as? String ?? "?" }
      step(
        "check done: \(events.count) events (\(kinds.joined(separator: ", "))) from \(senders(text)) senders",
        since: started)
      if let reason = result["l1Error"] as? String {
        stepPrivate("L1 check failed: \(reason)", since: started)
      }
      for event in events {
        guard !Task.isCancelled else { return ("expired", nil) }
        // Sign-out or account switch deletes or replaces the bundle while the check runs.
        let unchanged = await MainActor.run {
          (try? String(contentsOf: file, encoding: .utf8)) == text
        }
        guard unchanged else { break }
        guard let id = event["id"] as? String, let title = event["title"] as? String,
          let body = event["description"] as? String
        else { continue }
        guard !seen.contains(id) else { continue }
        found = true
        try await post(id, title, body)
        let nextSeen = seen.union([id])
        let stillUnchanged = await MainActor.run { () -> Bool in
          guard (try? String(contentsOf: file, encoding: .utf8)) == text else { return false }
          writeSeen(nextSeen)
          return true
        }
        guard stillUnchanged else { break }
        seen = nextSeen
      }
      guard !Task.isCancelled else { return ("expired", nil) }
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
      return ("check finished", found)
    } catch {
      stepPrivate("failed: \(error)", since: started)
      return ("failed", nil)
    }
  }

  static func step(_ text: String, since started: Date) {
    let ms = Int(Date().timeIntervalSince(started) * 1000)
    log.notice("[transfer-check] \(text, privacy: .public) at \(ms) ms")
  }

  private static func stepPrivate(_ text: String, since started: Date) {
    let ms = Int(Date().timeIntervalSince(started) * 1000)
    log.notice("[transfer-check] \(text, privacy: .private) at \(ms) ms")
  }

  /// The process's memory as iOS counts it against its limit: now, and the most since it started.
  static func footprint() -> String {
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
