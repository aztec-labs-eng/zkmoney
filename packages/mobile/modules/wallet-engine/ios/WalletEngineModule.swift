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
      guard let host = Self.host else {
        throw Exception(
          name: "WalletEngineNotStarted", description: "The wallet page has not started.")
      }
      return try await host.request(method: method, params: params)
    }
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
