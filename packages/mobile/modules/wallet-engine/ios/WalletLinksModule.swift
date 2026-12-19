import ExpoModulesCore

/// Universal links, from iOS to the wallet page. JavaScript hears only that a link arrived: the
/// URL, whose fragment can be a bearer secret, goes to the page without it. The counterpart of
/// `WalletLinksModule.kt` on Android.
public final class WalletLinksModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WalletLinks")

    Events("onLink")

    OnStartObserving("onLink") {
      Task { @MainActor [weak self] in
        UniversalLinks.inbox.onLink = { self?.sendEvent("onLink") }
      }
    }

    /// Hands the link that arrived last, else the one the page answered last, to the page's
    /// `openLink`, and resolves with the page's reply. Nil when no link is held, or when a newer
    /// link arrived while the page read this one, which the app then asks for. Rejects when the page
    /// cannot answer, and the link stays held.
    AsyncFunction("open") { @MainActor () async throws -> String? in
      guard let url = UniversalLinks.inbox.next() else { return nil }
      let params = try JSONSerialization.data(withJSONObject: ["url": url.absoluteString])
      let reply = try await WalletEngineModule.started().request(
        method: "openLink", params: String(decoding: params, as: UTF8.self))
      if WalletEngineModule.accepted(reply), !UniversalLinks.inbox.answered(url) { return nil }
      return reply
    }

    /// Forgets the link the page answered last: the person closed it, or its claim settled.
    AsyncFunction("done") { @MainActor () in
      UniversalLinks.inbox.done()
    }

    /// Opens the link the page answered last in Safari, and forgets it.
    AsyncFunction("openInBrowser") { @MainActor () in
      UniversalLinks.openInBrowser()
    }
  }
}
