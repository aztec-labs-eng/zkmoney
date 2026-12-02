import ExpoModulesCore
import UIKit

/// Relays the app's requests to the wallet engine in the app's JavaScript, and the engine's
/// messages to the handlers that sign, create passkeys and keep the store key. Both cross as JSON
/// text, through the module's events and functions.
@MainActor
final class EngineHost {
  /// Hears each state the engine posts, and nil when the engine is replaced.
  var onState: (String?) -> Void = { _ in }
  /// Hears each batch of Store values the app subscribed to, as JSON text.
  var onStores: (String) -> Void = { _ in }
  /// The last state the engine posted, for an app that starts listening after it.
  private(set) var state: String?
  /// The engine has posted since it last started: it takes requests.
  private var loaded = false
  /// Signs the payments the engine sends.
  let signer = PaymentSigner()
  /// Creates the passkey a sign-up asks for.
  let creator = PasskeyCreator()
  /// Tells the engine about the app's lifecycle, and holds background time for its work.
  let lifecycle = AppLifecycle()
  private let send: (String, [String: Any]) -> Void
  private var pending: [String: CheckedContinuation<String, Error>] = [:]

  init(send: @escaping (String, [String: Any]) -> Void) {
    self.send = send
    lifecycle.tell = { [weak self] event in self?.send("onEngineLifecycle", ["event": event]) }
  }

  /// Returns once the engine can take a request, or throws after `limit`. A sign-in may be asked
  /// while the engine still starts, and the passkey's answer waits here for it.
  func untilLoaded(within limit: Duration = .seconds(120)) async throws {
    let deadline = ContinuousClock.now + limit
    while !loaded {
      guard ContinuousClock.now < deadline else {
        throw Exception(
          name: "WalletEnginePageNotLoaded",
          description: "The wallet engine did not start in time to take the passkey's answer.",
          code: "WalletEnginePageNotLoaded")
      }
      try await Task.sleep(for: .milliseconds(250))
    }
  }

  /// The engine's reply to `method`, as JSON.
  func request(method: String, params: String) async throws -> String {
    let id = UUID().uuidString
    return try await withCheckedThrowingContinuation { reply in
      pending[id] = reply
      send("onEngineRequest", ["id": id, "method": method, "params": params])
    }
  }

  /// The engine's answer to the request `id`.
  func reply(id: String, reply: String?, error: String?) {
    guard let request = pending.removeValue(forKey: id) else { return }
    if let reply {
      request.resume(returning: reply)
    } else {
      request.resume(
        throwing: Exception(
          name: "WalletEngineReply", description: error ?? "The wallet engine replied without text."))
    }
  }

  /// A message from the engine, as a web view's page posted them.
  func message(kind: String?, body: String?) async throws -> String? {
    switch (kind, body) {
    case ("state", let json?):
      loaded = true
      state = json
      onState(json)
      lifecycle.pagePosted()
    case ("replaced", _):
      // A fresh engine holds no account: after a sign-out.
      loaded = false
      signer.credential = nil
      lifecycle.pageReplaced()
    case ("stores", let json?):
      onStores(json)
    case ("work", "start"):
      lifecycle.pageWorkStarted()
    case ("work", "end"):
      lifecycle.pageWorkEnded()
    case ("sign", let hash?):
      return try await signer.sign(hash, in: { Self.keyWindow() })
    case ("create", let ask?):
      return try await creator.create(ask, in: Self.keyWindow())
    case ("read", let ask?):
      return try await creator.read(ask, in: Self.keyWindow())
    case ("storeKey", _):
      return try await StoreKey.read()
    case ("app", _):
      return try AppVersion.bundled.json()
    case ("forgetStoreKey", _):
      try StoreKey.forget()
    case ("keepAccount", let record?):
      try KeptAccount.shared.keep(record)
    case ("forgetAccount", _):
      try KeptAccount.shared.forget()
    default:
      throw Exception(name: "WalletEngineRefused", description: "unknown message")
    }
    return nil
  }

  static func keyWindow() -> UIWindow? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
  }
}
