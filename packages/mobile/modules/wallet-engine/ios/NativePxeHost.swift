#if canImport(NativePxeCore)
import Foundation
import OSLog
import WebKit

/// The app's aztec-rs PXE, which the page calls in place of its own (internal-docs/mobile/native-pxe.md).
/// Its store sits beside the page's, encrypted with the same store key.
@MainActor
enum NativePxeHost {
  /// The page's name for the handler, by Aztec major.
  static let handler = "zkmPxeV6"

  /// Numbers and method names only, never a call's arguments.
  static let log = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "money.zk.mobile", category: "native-pxe")

  /// One store folder per rollup.
  private static let root = FileManager.default.urls(
    for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("native-pxe", isDirectory: true)
  /// barretenberg's CRS, which the first proof downloads.
  private static let crs = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("native-pxe-crs", isDirectory: true)

  /// The open PXE, and the options the page opened it with.
  private static var current: (options: String, pxe: NativePxe)?
  private static var opening: Task<NativePxe, Error>?

  /// Opens the PXE the page asks for, or keeps the one open with the same options.
  static func open(_ json: String) async throws {
    if current?.options == json { return }
    await stop()
    let task = Task { try await openNew(json) }
    opening = task
    defer { opening = nil }
    current = (json, try await task.value)
  }

  /// Runs one of the page's PXE calls and replies with its result as JSON text.
  static func call(_ method: String, _ args: String) async throws -> String {
    if method == "stop" {
      await stop()
      return "null"
    }
    _ = try await opening?.value
    guard let pxe = current?.pxe else {
      throw Failed(errorDescription: "the app's PXE is not open")
    }
    let started = Date()
    do {
      let result = try await pxe.call(method: method, args: args)
      log.notice("\(method, privacy: .public) in \(Int(Date().timeIntervalSince(started) * 1000)) ms")
      return result
    } catch let NativePxeError.Failed(reason) {
      log.error("\(method, privacy: .public) failed")
      throw Failed(errorDescription: reason)
    }
  }

  /// Stops the open PXE, which closes its store.
  static func stop() async {
    guard let open = current else { return }
    current = nil
    try? await open.pxe.stop()
  }

  /// Deletes every PXE store, once the page has forgotten the store key that opens them.
  static func remove() async {
    await stop()
    try? FileManager.default.removeItem(at: root)
  }

  private struct Options: Decodable {
    let nodeUrl: String
    let nodeApiKey: String?
    let l1ChainId: UInt64
    let rollupVersion: UInt64
    let rollupAddress: String
    let proverEnabled: Bool
  }

  struct Failed: LocalizedError {
    let errorDescription: String?
  }

  private static func openNew(_ json: String) async throws -> NativePxe {
    let options = try JSONDecoder().decode(Options.self, from: Data(json.utf8))
    guard let artifacts = Bundle.main.url(forResource: "native-pxe-artifacts", withExtension: nil)
    else { throw Failed(errorDescription: "the app carries no PXE artifacts") }
    let folder = root.appendingPathComponent(options.rollupAddress.lowercased(), isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: crs, withIntermediateDirectories: true)
    let key = try await StoreKey.read()
    let config = NativePxeConfig(
      nodeUrl: options.nodeUrl,
      nodeApiKey: options.nodeApiKey,
      dataDirectory: folder.path,
      storeKey: bytes(hex: key),
      artifactsDirectory: artifacts.path,
      crsDirectory: crs.path,
      crsBundleDirectory: nil,
      proverEnabled: options.proverEnabled,
      l1ChainId: options.l1ChainId,
      rollupVersion: options.rollupVersion)
    do {
      return try await openNativePxe(config: config)
    } catch let NativePxeError.Failed(reason) {
      log.error("the PXE did not open")
      throw Failed(errorDescription: reason)
    }
  }

  private static func bytes(hex: String) -> Data {
    var data = Data(capacity: hex.count / 2)
    var index = hex.startIndex
    while index < hex.endIndex {
      let next = hex.index(index, offsetBy: 2)
      if let byte = UInt8(hex[index..<next], radix: 16) { data.append(byte) }
      index = next
    }
    return data
  }
}

extension EngineHost {
  func installPxe(in content: WKUserContentController) {
    content.addScriptMessageHandler(self, contentWorld: .page, name: NativePxeHost.handler)
  }

  /// `{ open }` opens the PXE with the page's options, as JSON text. `{ method, args }` runs one
  /// call, with its arguments as JSON text, and replies with its result as JSON text. A call holds
  /// background time until it replies, as a proof does.
  func pxe(_ body: Any, _ reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
    let message = body as? [String: Any]
    if let options = message?["open"] as? String {
      answer(reply) {
        try await NativePxeHost.open(options)
        return nil
      }
      return
    }
    guard let method = message?["method"] as? String, let args = message?["args"] as? String else {
      reply(nil, "the PXE message names no method")
      return
    }
    let hold = lifecycle.hold("zk.money PXE")
    answer({ [lifecycle] value, error in
      if method == "proveTx" && error == nil { lifecycle.proofEnded() }
      reply(value, error)
      hold.end()
    }) {
      try await NativePxeHost.call(method, args)
    }
  }
}
#endif
