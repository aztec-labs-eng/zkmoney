#if canImport(ZkmProverV6)
import Foundation
import WebKit
import ZkmProverV6

/// Makes a transaction's Chonk proof with the app's own barretenberg, in this process
/// (docs/mobile/README.md, "Proving").
enum ChonkProver {
  /// The proof in the two forms the page's `NativeProof` names.
  struct Proof: Sendable {
    let fields: Data
    let compressed: Data
  }

  struct Failed: LocalizedError {
    let errorDescription: String?
  }

  /// Both figures are provisional (docs/mobile/README.md, "Proving").
  private static let lowMemoryBelowBytes: UInt64 = 3 << 30
  private static let lowMemoryFreeBytes = 1 << 30

  private static let lowMemory: Bool = {
    #if DEBUG
    // A launch argument, `-ZKMProverLowMemory YES` or `NO`, lands in the defaults.
    let key = "ZKMProverLowMemory"
    if UserDefaults.standard.object(forKey: key) != nil {
      return UserDefaults.standard.bool(forKey: key)
    }
    #endif
    return ProcessInfo.processInfo.physicalMemory < lowMemoryBelowBytes
  }()

  /// Each proof's steps, for as long as it runs.
  private static let work = FileManager.default.temporaryDirectory
    .appendingPathComponent("zkm-prover", isDirectory: true)
  private static let crs = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("zkm-prover-v6-crs", isDirectory: true)

  /// Deletes the steps of a proof that a killed app left behind.
  static func clear() {
    try? FileManager.default.removeItem(at: work)
  }

  /// Proves `steps`, which the page's `serializePrivateExecutionSteps` wrote. `zkm_prove_v6` runs
  /// one proof at a time.
  static func prove(_ steps: Data) async throws -> Proof {
    try await withCheckedThrowingContinuation { continuation in
      let thread = Thread { continuation.resume(with: Result { try proveNow(steps) }) }
      // A thread that a task runs on has 512 KB.
      thread.stackSize = 8 << 20
      thread.qualityOfService = .userInitiated
      thread.start()
    }
  }

  private static func proveNow(_ steps: Data) throws -> Proof {
    let files = FileManager.default
    if lowMemory {
      // What is free now: iOS may not purge what it counts as freeable before the disk fills.
      let free = try files.temporaryDirectory
        .resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity
      guard let free, free >= lowMemoryFreeBytes else {
        throw Failed(errorDescription: "too little free storage for a low memory proof")
      }
    }
    let run = work.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try files.createDirectory(at: run, withIntermediateDirectories: true)
    defer { try? files.removeItem(at: run) }
    try files.createDirectory(at: crs, withIntermediateDirectories: true)
    let inputs = run.appendingPathComponent("steps.msgpack")
    try steps.write(to: inputs, options: .completeFileProtection)
    let out = run.appendingPathComponent("out", isDirectory: true)
    var reason = [CChar](repeating: 0, count: 1024)
    let status = zkm_prove_v6(
      inputs.path, out.path, crs.path, lowMemory ? 1 : 0, &reason, Int32(reason.count))
    guard status == 0 else { throw Failed(errorDescription: String(cString: reason)) }
    return Proof(
      fields: try Data(contentsOf: out.appendingPathComponent("proof")),
      compressed: try Data(contentsOf: out.appendingPathComponent("proof.compressed")))
  }
}

extension EngineHost {
  /// The page's name for the handler that makes proofs of this Aztec version.
  static let prover = "zkmProverV6"

  func installProver(in content: WKUserContentController) {
    ChonkProver.clear()
    content.addScriptMessageHandler(self, contentWorld: .page, name: Self.prover)
  }

  /// Proves the steps the page sent and replies with the proof's two forms, all as base64.
  func prove(_ body: Any, _ reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
    guard let text = body as? String, let steps = Data(base64Encoded: text) else {
      reply(nil, "the steps are not base64")
      return
    }
    Task {
      do {
        let proof = try await ChonkProver.prove(steps)
        reply(
          [
            "proof": proof.fields.base64EncodedString(),
            "compressed": proof.compressed.base64EncodedString(),
          ], nil)
      } catch {
        reply(nil, error.localizedDescription)
      }
    }
  }
}
#endif
