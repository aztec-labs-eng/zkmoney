#if canImport(ZkmProverV6)
import Foundation
import OSLog
import WebKit
import ZkmProverV6

/// Makes a transaction's Chonk proof with the app's own barretenberg, in this process
/// (internal-docs/mobile/README.md, "Proving").
enum ChonkProver {
  /// The proof in the two forms the page's `NativeProof` names.
  struct Proof: Sendable {
    let fields: Data
    let compressed: Data
  }

  struct Failed: LocalizedError {
    /// Which check failed, for the log: the reason's words may quote an input, the step never does.
    let step: String
    let errorDescription: String?
  }

  /// The figure is provisional (internal-docs/mobile/README.md, "Proving").
  private static let lowMemoryFreeBytes = 1 << 30

  /// Normal mode on every phone: barretenberg 6.0.0's low memory mode takes as much memory as
  /// normal mode, and more time (internal-docs/mobile/native-prover.md, "Parity test"). Streamed proofs take
  /// normal mode, so the page proves in one go while low memory mode is on.
  static let lowMemory: Bool = {
    #if DEBUG
    // A launch argument, `-ZKMProverLowMemory YES`, lands in the defaults.
    return UserDefaults.standard.bool(forKey: "ZKMProverLowMemory")
    #else
    return false
    #endif
  }()

  /// In Release too: each proof's time, mode, outcome and size, and what its CRS cost. Numbers and
  /// outcomes only, never the steps or the proof.
  private static let log = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "money.zk.mobile", category: "prover")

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
    try await onProverThread { try proveLogged(steps) }
  }

  /// Runs `body` on a thread of its own, with the stack that barretenberg proves on.
  private static func onProverThread<T>(_ body: @escaping () throws -> T) async throws -> T {
    try await withCheckedThrowingContinuation { continuation in
      let thread = Thread { continuation.resume(with: Result { try body() }) }
      // A thread that a task runs on has 512 KB.
      thread.stackSize = 8 << 20
      thread.qualityOfService = .userInitiated
      thread.start()
    }
  }

  /// The open streamed proof's folder, and when its first step arrived. Only `inTurn`'s work reaches
  /// them, one streamed message at a time.
  private static var streamFolder: URL?
  private static var streamStarted = Date()
  private static var streamSteps = 0
  /// The last streamed message's work, which the next one waits for.
  @MainActor private static var tail: Task<Void, Never>?

  /// Adds one step, which the page's `serializePrivateExecutionSteps` wrote as a list of one.
  @MainActor static func step(_ step: Data, first: Bool) -> Task<Void, Error> {
    inTurn { try stepNow(step, first: first) }
  }

  /// Proves the streamed steps, after every step sent before this call.
  @MainActor static func finish() -> Task<Proof, Error> {
    inTurn { try finishNow() }
  }

  /// Runs `body` on the prover's thread once every streamed message before it has run, and logs a
  /// failure. It queues `body` before it returns, so messages run in the order the caller sent them.
  @MainActor private static func inTurn<T>(_ body: @escaping () throws -> T) -> Task<T, Error> {
    let previous = tail
    let task = Task<T, Error> {
      await previous?.value
      do {
        return try await onProverThread(body)
      } catch {
        let step = (error as? Failed)?.step ?? "files"
        log.error("streamed proof failed at \(step, privacy: .public)")
        throw error
      }
    }
    tail = Task { _ = try? await task.value }
    return task
  }

  private static func stepNow(_ step: Data, first: Bool) throws {
    let files = FileManager.default
    if first {
      if let open = streamFolder { try? files.removeItem(at: open) }
      streamFolder = nil
      let folder = work.appendingPathComponent(UUID().uuidString, isDirectory: true)
      try files.createDirectory(at: folder, withIntermediateDirectories: true)
      try files.createDirectory(at: crs, withIntermediateDirectories: true)
      seed()
      streamFolder = folder
      streamStarted = Date()
      streamSteps = 0
      log.notice("streamed proof started")
    }
    guard let folder = streamFolder else {
      throw Failed(step: "stream", errorDescription: "no streamed proof is open")
    }
    do {
      let file = folder.appendingPathComponent("step.msgpack")
      try step.write(to: file, options: .completeFileProtection)
      defer { try? files.removeItem(at: file) }
      var reason = [CChar](repeating: 0, count: 1024)
      guard
        zkm_stream_step_v6(file.path, crs.path, first ? 1 : 0, &reason, Int32(reason.count)) == 0
      else {
        throw Failed(step: "stream step", errorDescription: String(cString: reason))
      }
      streamSteps += 1
    } catch {
      // A failed step ends the streamed proof, as it does in the library.
      streamFolder = nil
      try? files.removeItem(at: folder)
      throw error
    }
  }

  private static func finishNow() throws -> Proof {
    guard let folder = streamFolder else {
      throw Failed(step: "stream", errorDescription: "no streamed proof is open")
    }
    streamFolder = nil
    defer { try? FileManager.default.removeItem(at: folder) }
    let started = Date()
    let out = folder.appendingPathComponent("out", isDirectory: true)
    var reason = [CChar](repeating: 0, count: 1024)
    guard zkm_stream_finish_v6(out.path, &reason, Int32(reason.count)) == 0 else {
      throw Failed(step: "stream finish", errorDescription: String(cString: reason))
    }
    log.notice(
      """
      streamed proof ok, \(streamSteps, privacy: .public) steps, finish took \
      \(Date().timeIntervalSince(started), format: .fixed(precision: 2), privacy: .public) s, \
      \(Date().timeIntervalSince(streamStarted), format: .fixed(precision: 2), privacy: .public) s \
      since the first step
      """)
    return try readProof(out)
  }

  /// The proof the framework wrote to `out`, in its two forms.
  private static func readProof(_ out: URL) throws -> Proof {
    Proof(
      fields: try Data(contentsOf: out.appendingPathComponent("proof")),
      compressed: try Data(contentsOf: out.appendingPathComponent("proof.compressed")))
  }

  private static func proveLogged(_ steps: Data) throws -> Proof {
    let mode = lowMemory ? "low" : "normal"
    seed()
    let started = Date()
    let cached = crsSizes()
    log.notice("proof started, \(mode, privacy: .public) memory mode")
    let made = Result { try proveNow(steps) }
    let seconds = Date().timeIntervalSince(started)
    // `zkm_prove_v6` downloads what it lacks of the CRS, so the proof's time includes the download.
    let fetched = crsSizes().filter { cached[$0.key] != $0.value }
    let fetchedBytes = fetched.values.reduce(0, +)
    switch made {
    case .success(let proof):
      log.notice(
        """
        proof ok in \(seconds, format: .fixed(precision: 2), privacy: .public) s, \
        \(mode, privacy: .public) memory mode, \(proof.fields.count, privacy: .public) bytes, \
        \(proof.compressed.count, privacy: .public) compressed, CRS downloaded \
        \(fetched.count, privacy: .public) files, \(fetchedBytes, privacy: .public) bytes
        """)
    case .failure(let error):
      // The framework's words are free text, which could quote an input, so they stay private.
      let step = (error as? Failed)?.step ?? "files"
      log.error(
        """
        proof failed at \(step, privacy: .public) in \
        \(seconds, format: .fixed(precision: 2), privacy: .public) s, \
        \(mode, privacy: .public) memory mode, CRS downloaded \
        \(fetched.count, privacy: .public) files, \(fetchedBytes, privacy: .public) bytes: \
        \(error.localizedDescription)
        """)
    }
    return try made.get()
  }

  /// Copies the app's CRS into the folder, once, so the first proof downloads none. Barretenberg
  /// reads this file before it downloads, and replaces it when a proof needs more points.
  private static func seed() {
    let name = "bn254_g1_compressed.dat"
    let file = crs.appendingPathComponent(name)
    guard !FileManager.default.fileExists(atPath: file.path),
      let bundled = Bundle.main.url(
        forResource: name, withExtension: nil, subdirectory: crs.lastPathComponent)
    else { return }
    try? FileManager.default.createDirectory(at: crs, withIntermediateDirectories: true)
    try? FileManager.default.copyItem(at: bundled, to: file)
  }

  /// Each CRS file's size, by name. Sizes alone: a file's dates are an API the App Store asks a
  /// reason for.
  private static func crsSizes() -> [String: Int] {
    let files =
      (try? FileManager.default.contentsOfDirectory(
        at: crs, includingPropertiesForKeys: [.fileSizeKey])) ?? []
    return files.reduce(into: [:]) { sizes, file in
      let values = try? file.resourceValues(forKeys: [.fileSizeKey])
      sizes[file.lastPathComponent] = values?.fileSize ?? 0
    }
  }

  private static func proveNow(_ steps: Data) throws -> Proof {
    let files = FileManager.default
    if lowMemory {
      // What is free now: iOS may not purge what it counts as freeable before the disk fills.
      let free = try files.temporaryDirectory
        .resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity
      guard let free, free >= lowMemoryFreeBytes else {
        throw Failed(
          step: "free storage", errorDescription: "too little free storage for a low memory proof")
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
    guard status == 0 else {
      throw Failed(step: "framework", errorDescription: String(cString: reason))
    }
    return try readProof(out)
  }
}

extension EngineHost {
  /// The page's name for the handler that makes proofs of this Aztec version.
  static let prover = "zkmProverV6"

  func installProver(in content: WKUserContentController) {
    ChonkProver.clear()
    content.addScriptMessageHandler(self, contentWorld: .page, name: Self.prover)
    // The page streams a proof's steps to a handler that `streams`, in normal memory mode only.
    // WebKit may drop a handler's wrapper, and the flag with it, when nothing holds it, so a global
    // holds it.
    content.addUserScript(
      WKUserScript(
        source: """
          (() => {
            const prover = window.webkit.messageHandlers.\(Self.prover)
            prover.streams = \(!ChonkProver.lowMemory)
            Object.defineProperty(window, "__\(Self.prover)", { value: prover })
          })()
          """,
        injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
  }

  /// Proves the steps the page sent and replies with the proof's two forms, all as base64. A
  /// dictionary body is a streamed proof's message instead.
  func prove(_ body: Any, _ reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
    if let message = body as? [String: Any] {
      stream(message, reply)
      return
    }
    guard let text = body as? String, let steps = Data(base64Encoded: text) else {
      reply(nil, "the steps are not base64")
      return
    }
    answerHeld(reply) { [self] in proofReply(try await ChonkProver.prove(steps)) }
  }

  /// A streamed proof's message: `{ step, first }` adds a step, as base64, and `{ finish: true }`
  /// replies with the proof as `prove` does. The prover runs them in the order the page sent them.
  private func stream(
    _ body: [String: Any], _ reply: @escaping @MainActor @Sendable (Any?, String?) -> Void
  ) {
    if body["finish"] as? Bool == true {
      let proof = ChonkProver.finish()
      answerHeld(reply) { [self] in proofReply(try await proof.value) }
      return
    }
    guard let text = body["step"] as? String, let step = Data(base64Encoded: text) else {
      reply(nil, "the step is not base64")
      return
    }
    let added = ChonkProver.step(step, first: body["first"] as? Bool == true)
    answerHeld(reply) { [self] in
      try await added.value
      lifecycle.provedPart()
      return nil
    }
  }

  /// Replies as `answer` does, and holds background time until it has.
  private func answerHeld(
    _ reply: @escaping @MainActor @Sendable (Any?, String?) -> Void,
    _ work: @escaping @MainActor () async throws -> Any?
  ) {
    let hold = lifecycle.hold("zk.money native proof")
    answer({ value, error in
      reply(value, error)
      hold.end()
    }, work)
  }

  /// The proof's reply. The native proof ended, which the Live Activity hears.
  private func proofReply(_ proof: ChonkProver.Proof) -> [String: String] {
    lifecycle.proofEnded()
    return [
      "proof": proof.fields.base64EncodedString(),
      "compressed": proof.compressed.base64EncodedString(),
    ]
  }
}
#endif
