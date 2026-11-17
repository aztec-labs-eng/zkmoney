import ExpoModulesCore
import UIKit

public final class WalletEngineModule: Module {
  /// One for the process. Reloading the app's JavaScript makes a new module, and a second page
  /// could not open the PXE's data while the first holds it.
  @MainActor private static var host: EngineHost?

  public func definition() -> ModuleDefinition {
    Name("WalletEngine")

    Events("onState")

    /// Starts the page if it is not running. Resolves with the page's last state, as JSON, or nil.
    AsyncFunction("start") { @MainActor [weak self] () async throws -> String? in
      let window = Self.keyWindow()
      let host = try Self.host ?? Self.makeHost(in: window)
      if let window { host.attach(to: window) }
      host.onState = { [weak self] json in self?.sendEvent("onState", ["state": json]) }
      return host.state
    }

    AsyncFunction("request") {
      @MainActor (method: String, params: String) async throws -> String in
      // A release build signs in through `signInWithPasskey` alone, and creates a passkey through
      // `requestCreating` alone, so its JavaScript never holds a passkey's answer.
      #if !DEBUG
      if Self.recorded.contains(method) {
        throw Exception(
          name: "WalletEngineRefused",
          description: "Only a passkey sheet's answer reaches \(method).")
      }
      #endif
      return try await Self.started().request(method: method, params: params)
    }

    /// A payment the user has just confirmed: the page may ask the signed-in passkey for one
    /// signature while the request runs. Only a request the page's signing policy allows opens
    /// that window, and an action request only for the action it names.
    AsyncFunction("requestSigned") {
      @MainActor (method: String, params: String) async throws -> String in
      let host = try Self.started()
      guard SigningPolicy.bundled?.signs(method, params: params) == true else {
        throw Exception(
          name: "WalletEngineRefused", description: "\(method) takes no signature.")
      }
      return try await host.signer.approving {
        try await host.request(method: method, params: params)
      }
    }

    /// A sign-up the user has just confirmed: the page may have iOS create one passkey while the
    /// request runs, and read it once. The passkey it created signs from then on.
    AsyncFunction("requestCreating") {
      @MainActor (method: String, params: String) async throws -> String in
      let host = try Self.started()
      guard Self.creating.contains(method) else {
        throw Exception(
          name: "WalletEngineRefused", description: "\(method) creates no passkey.")
      }
      let (reply, created) = try await host.creator.approving {
        try await host.request(method: method, params: params)
      }
      // The page creates a passkey only while no account is signed in, and the account that
      // follows opens with it.
      if Self.accepted(reply), let created { host.signer.credential = created }
      return reply
    }

    /// The words of the notification the app posts if it leaves now, while the page's operation
    /// would pause with it. Nil words disarm it, once leaving loses nothing.
    AsyncFunction("setLeaveNotice") { @MainActor (title: String?, body: String?) async in
      guard let notice = Self.host?.lifecycle.notice else { return }
      if let title, let body { notice.arm(title: title, body: body) } else { notice.disarm() }
    }

    /// The bundled page's passkey domain, nil when it names none.
    Function("passkeyDomain") { () -> String? in
      PasskeyRequest.bundled?.rpId
    }

    /// Asks iOS for a passkey and hands its answer to the page's `signIn`. Nil when the user
    /// dismissed the sheet.
    AsyncFunction("signInWithPasskey") { @MainActor () async throws -> String? in
      let host = try Self.started()
      guard let request = PasskeyRequest.bundled else {
        throw Exception(
          name: "WalletEnginePasskeyUnavailable",
          description: "This build cannot ask iOS for a passkey.")
      }
      guard let window = Self.keyWindow() else {
        throw Exception(
          name: "WalletEngineNoWindow",
          description: "The app has no window to show the passkey sheet in.")
      }
      guard let asked = try await PasskeyPrompt(window: window).ask(request) else { return nil }
      let reply = try await host.request(method: "signIn", params: asked.answer)
      // The passkey of the account the page holds signs its payments. A sign-in the page
      // refused leaves the account it held, and its passkey, as they were.
      if Self.accepted(reply) { host.signer.credential = asked.credential }
      return reply
    }
  }

  /// The page's requests that create a passkey (`CreatingMethod` in its protocol).
  private static let creating: Set<String> = ["createPasskey"]
  /// The page's requests that take a recorded passkey answer, which a release build refuses.
  private static let recorded: Set<String> = ["signIn", "createPasskeyFromRecord"]

  /// Whether the page's reply, an `EngineReply`, says the request went through.
  private static func accepted(_ reply: String) -> Bool {
    let fields = try? JSONSerialization.jsonObject(with: Data(reply.utf8)) as? [String: Any]
    return fields?["ok"] as? Bool == true
  }

  @MainActor
  private static func started() throws -> EngineHost {
    guard let host else {
      throw Exception(
        name: "WalletEngineNotStarted", description: "The wallet page has not started.")
    }
    return host
  }

  @MainActor
  private static func makeHost(in window: UIWindow?) throws -> EngineHost {
    guard let page = EnginePageScheme.bundled else {
      throw Exception(
        name: "WalletEnginePageMissing",
        description:
          "The app was built without the wallet page. Run `pnpm engine:sync`, then build it again.")
    }
    guard let window else {
      throw Exception(
        name: "WalletEngineNoWindow",
        description: "The app has no window to hold the wallet page yet.")
    }
    let host = EngineHost(window: window, page: page)
    Self.host = host
    return host
  }

  @MainActor
  private static func keyWindow() -> UIWindow? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
  }
}
