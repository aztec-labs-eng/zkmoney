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
      // A release build signs in through `signInWithPasskey` alone, so its JavaScript never
      // holds a passkey's answer.
      #if !DEBUG
      if method == "signIn" {
        throw Exception(
          name: "WalletEngineRefused", description: "Only a passkey sheet's answer signs in.")
      }
      #endif
      return try await Self.started().request(method: method, params: params)
    }

    /// Nil when iOS cannot be asked: it is older than 18, or the bundled page names no domain.
    Function("passkeyDomain") { () -> String? in
      guard #available(iOS 18.0, *) else { return nil }
      return PasskeyRequest.bundled?.rpId
    }

    /// The answer goes from iOS to the page here, so the PRF outputs never reach the app's
    /// JavaScript.
    AsyncFunction("signInWithPasskey") { @MainActor () async throws -> String? in
      let host = try Self.started()
      guard #available(iOS 18.0, *), let request = PasskeyRequest.bundled else {
        throw Exception(
          name: "WalletEnginePasskeyUnavailable",
          description: "This build cannot ask iOS for a passkey.")
      }
      guard let window = Self.keyWindow() else {
        throw Exception(
          name: "WalletEngineNoWindow",
          description: "The app has no window to show the passkey sheet in.")
      }
      guard let answer = try await PasskeyPrompt(window: window).ask(request) else { return nil }
      return try await host.request(method: "signIn", params: answer)
    }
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
