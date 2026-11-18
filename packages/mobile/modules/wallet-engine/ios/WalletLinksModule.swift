import ExpoModulesCore

/// Universal links, from iOS to the wallet page. JavaScript hears only that a link arrived: the
/// URL, whose fragment can be a bearer secret, goes to the page without it.
public final class WalletLinksModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WalletLinks")

    Events("onLink")

    OnStartObserving("onLink") {
      Task { @MainActor [weak self] in
        LinkInbox.onLink = { self?.sendEvent("onLink") }
      }
    }

    /// Hands the link the app was last opened with to the page's `openLink`, and resolves with the
    /// page's reply. Nil when no link waits.
    AsyncFunction("open") { @MainActor () async throws -> String? in
      guard let url = LinkInbox.take() else { return nil }
      let params = try JSONSerialization.data(withJSONObject: ["url": url.absoluteString])
      return try await WalletEngineModule.started().request(
        method: "openLink", params: String(decoding: params, as: UTF8.self))
    }

    /// Opens the link the page read last in Safari, where the web wallet takes it.
    AsyncFunction("openInBrowser") { @MainActor () async in
      LinkInbox.openInBrowser()
    }
  }
}
