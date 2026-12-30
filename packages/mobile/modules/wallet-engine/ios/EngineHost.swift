import ExpoModulesCore
import UIKit
import WebKit

/// The wallet page in a web view that never shows. It relays the page's state to the app and the
/// app's requests to the page, both as JSON text, so nothing is converted on the way.
@MainActor
final class EngineHost: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
  /// The page's name for this handler, and for its own entry on `window`.
  private static let bridge = "zkmEngine"
  /// The page's own data store. It never changes: a new identifier would open an empty store.
  private static let dataStore = UUID(uuidString: "6F1C2A47-3B9E-4D58-9A0C-5E2B7F14D8C3")!

  /// Hears each state the page posts, and nil when the page's process ends.
  var onState: (String?) -> Void = { _ in }
  /// Hears each batch of Store values the app subscribed to, as JSON text.
  var onStores: (String) -> Void = { _ in }
  /// The last state the page posted, for an app that starts listening after it.
  private(set) var state: String?
  /// The page has put its entry on `window` since it last loaded: it posts its first state right
  /// after.
  private var loaded = false
  /// Counts the pages that went away, so a request can tell that its page went before it replied.
  private var pagesGone = 0
  /// The account a page handed over before it reloaded onto it, until the next page takes it. It
  /// rests in memory alone, so a closed app holds none.
  private var handed: String?
  /// Signs the payments the page sends.
  let signer = PaymentSigner()
  /// Creates the passkey a sign-up asks for.
  let creator = PasskeyCreator()
  /// Makes the phone key a sign-up's choice asks for.
  let phoneKeys = PhoneKeyMaker()
  /// Tells the page about the app's lifecycle, and holds background time for its work.
  let lifecycle: AppLifecycle
  private let web: WKWebView

  /// Loads the page. WebKit suspends a web view outside a window, so it sits in `window`.
  init(window: UIWindow, page: URL) {
    let content = WKUserContentController()
    let config = WKWebViewConfiguration()
    config.userContentController = content
    // A store of its own keeps the page's data away from any other web view's, and from the
    // tracking prevention another view's taps would turn on for it.
    config.websiteDataStore = WKWebsiteDataStore(forIdentifier: Self.dataStore)
    config.setURLSchemeHandler(EnginePageScheme(root: page), forURLScheme: EnginePageScheme.scheme)
    // bb.js sizes its memory by the user agent, and a desktop one gets a Mac's sizes.
    config.defaultWebpagePreferences.preferredContentMode = .mobile
    #if DEBUG
    content.addUserScript(
      WKUserScript(
        source: Self.reportErrors, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    #endif
    web = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: config)
    lifecycle = AppLifecycle()
    super.init()
    content.addScriptMessageHandler(self, contentWorld: .page, name: Self.bridge)
    #if canImport(ZkmProverV6)
    installProver(in: content)
    #endif
    #if DEBUG
    web.isInspectable = true
    #endif
    web.navigationDelegate = self
    lifecycle.tell = { [weak self] event in self?.tell(event) }
    lifecycle.askPage = { [weak self] answered in
      self?.web.callAsyncJavaScript("return true", arguments: [:], in: nil, in: .page) { _ in
        MainActor.assumeIsolated { answered() }
      }
    }
    lifecycle.keepPage = { [weak self] in
      self?.web.callAsyncJavaScript(
        "await window.\(Self.bridge)?.stay()", arguments: [:], in: nil, in: .page,
        completionHandler: nil)
    }
    web.alpha = 0.01
    web.isUserInteractionEnabled = false
    web.accessibilityElementsHidden = true
    attach(to: window)
    web.load(URLRequest(url: EnginePageScheme.start))
    Self.removeOldStore()
  }

  /// Builds before the page's own store kept its data, in the clear, in the default one, which no
  /// other web view uses. The module deletes that once, and each launch tries until it has.
  private static func removeOldStore() {
    let removed = "money.zk.wallet.old-store-removed"
    guard !UserDefaults.standard.bool(forKey: removed) else { return }
    let store = WKWebsiteDataStore.default()
    let types = WKWebsiteDataStore.allWebsiteDataTypes()
    store.fetchDataRecords(ofTypes: types) { records in
      #if DEBUG
      NSLog("[wallet page] deleting %d records of the default data store", records.count)
      #endif
      store.removeData(ofTypes: types, modifiedSince: .distantPast) {
        UserDefaults.standard.set(true, forKey: removed)
      }
    }
  }

  /// Moves the web view when the app has a new window, as after its scene reconnects.
  func attach(to window: UIWindow) {
    if web.window !== window { window.insertSubview(web, at: 0) }
  }

  /// Returns once the page can take a request, or throws after `limit`. A sign-in may be asked
  /// while the page still loads, and the passkey's answer waits here for it.
  func untilLoaded(within limit: Duration = .seconds(120)) async throws {
    let deadline = ContinuousClock.now + limit
    while !loaded {
      guard ContinuousClock.now < deadline else {
        throw Exception(
          name: "WalletEnginePageNotLoaded",
          description: "The wallet page did not load in time to take the passkey's answer.",
          code: "WalletEnginePageNotLoaded")
      }
      try await Task.sleep(for: .milliseconds(250))
    }
  }

  /// The page's reply to `method`, as JSON. Throws `WalletEnginePageNotLoaded` while the page has
  /// not loaded, and `WalletEnginePageLost` when the page took the request and went away before it
  /// replied: what it ran may go on in the page that loads next.
  func request(method: String, params: String) async throws -> String {
    let body = """
      const entry = window.\(Self.bridge)
      if (!entry) throw new Error("the wallet page has not loaded")
      return entry.request(method, params)
      """
    let asked = pagesGone
    let took = loaded
    let reply: Any?
    do {
      reply = try await web.callAsyncJavaScript(
        body, arguments: ["method": method, "params": params], in: nil, contentWorld: .page)
    } catch {
      // A page that had not loaded when asked took nothing.
      guard took else {
        throw Exception(
          name: "WalletEnginePageNotLoaded",
          description: "The wallet page has not loaded.",
          code: "WalletEnginePageNotLoaded")
      }
      // WebKit gets no result from a page whose process ended, nor from one a new page replaced.
      let unanswered = (error as? WKError)?.code == .javaScriptResultTypeIsUnsupported
      guard pagesGone != asked || unanswered else { throw error }
      throw Exception(
        name: "WalletEnginePageLost",
        description: "The wallet page went away before it replied.",
        code: "WalletEnginePageLost")
    }
    guard let reply = reply as? String else {
      throw Exception(
        name: "WalletEngineReply", description: "The wallet page replied without text.")
    }
    return reply
  }

  /// Calls the page's `lifecycle` entry. A page that has not put it on `window` yet hears where
  /// the app is with its first state.
  private func tell(_ event: String) {
    web.callAsyncJavaScript(
      "window.\(Self.bridge)?.lifecycle(event)", arguments: ["event": event], in: nil, in: .page,
      completionHandler: nil)
  }

  #if DEBUG
  /// A web view that never shows has no console, so a debug build logs the page's uncaught errors.
  private static let reportErrors = """
    (() => {
      const handler = window.webkit.messageHandlers.\(bridge)
      const log = (text) => handler.postMessage({ kind: "log", body: String(text) })
      const loadFailure = (e) => `could not load ${e.target?.src ?? e.target?.href}`
      addEventListener("error", (e) => log(e.message || loadFailure(e)), true)
      addEventListener("unhandledrejection", (e) => log(e.reason?.stack ?? e.reason))
    })()
    """
  #endif

  func userContentController(
    _ controller: WKUserContentController,
    didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
  ) {
    // WebKit gives the handler to every frame; only the page itself is heard.
    let origin = message.frameInfo.securityOrigin
    guard message.frameInfo.isMainFrame, origin.`protocol` == EnginePageScheme.scheme,
      origin.host == EnginePageScheme.host
    else {
      replyHandler(nil, "unknown sender")
      return
    }
    #if canImport(ZkmProverV6)
    if message.name == Self.prover {
      prove(message.body, replyHandler)
      return
    }
    #endif
    let body = message.body as? [String: Any]
    switch (body?["kind"] as? String, body?["body"] as? String) {
    case ("state", let json?):
      loaded = true
      state = json
      onState(json)
      lifecycle.pagePosted()
      replyHandler(nil, nil)
    case ("stores", let json?):
      if appAway {
        BackgroundTask.log.notice("\(WorkLogCopy.storesWhileAway, privacy: .public)")
      }
      onStores(json)
      replyHandler(nil, nil)
    case ("work", "start"):
      lifecycle.pageWorkStarted()
      replyHandler(nil, nil)
    case ("work", "end"):
      lifecycle.pageWorkEnded()
      replyHandler(nil, nil)
    case ("sign", let hash?):
      answer(replyHandler) { [web, signer] in try await signer.sign(hash, in: { web.window }) }
    case ("create", let ask?):
      answer(replyHandler) { [web, creator] in try await creator.create(ask, in: web.window) }
    case ("read", let ask?):
      answer(replyHandler) { [web, creator] in try await creator.read(ask, in: { web.window }) }
    case ("phoneKey", let slot?):
      answer(replyHandler) { try await Task.detached { try PhoneKeyMaker.state(slot) }.value }
    case ("makePhoneKey", let slot?):
      answer(replyHandler) { [phoneKeys] in try await phoneKeys.make(slot) }
    case ("forgetPhoneKey", _):
      answer(replyHandler) { [phoneKeys] in try await phoneKeys.forget() }
    case ("signPhoneKey", let asked?):
      answer(replyHandler) { [signer] in try await signer.signPhoneKey(asked) }
    case ("storeKey", _):
      answer(replyHandler) { try await StoreKey.read() }
    case ("app", _):
      answer(replyHandler) { try AppVersion.bundled.json() }
    case ("forgetStoreKey", _):
      // TEST ONLY: a wipe also drops the transfer-check bundle, which holds the account's address
      // secret, as on Android, and stops its pushes (TransferCheck.swift).
      TransferCheck.delete()
      TransferCheck.forgetPush()
      do {
        try StoreKey.forget()
        replyHandler(nil, nil)
      } catch {
        replyHandler(nil, error.localizedDescription)
      }
    case ("keepAccount", let record?):
      do {
        try KeptAccount.shared.keep(record)
        replyHandler(nil, nil)
      } catch {
        replyHandler(nil, error.localizedDescription)
      }
    case ("handOffAccount", let record?):
      handed = record
      replyHandler(nil, nil)
    // The page that loads next opens the account, whose passkey signs its payments.
    case ("takeHandedAccount", _):
      let record = handed
      handed = nil
      if let id = record.flatMap(KeptAccount.credential(in:)),
        let credential = Data(base64url: id)
      {
        signer.credential = credential
      }
      replyHandler(record, nil)
    // TEST ONLY: the bundle the transfer-check background task reads (TransferCheck.swift).
    case ("transferCheckBundle", let bundle?):
      do {
        try TransferCheck.save(bundle)
        replyHandler(nil, nil)
      } catch {
        replyHandler(nil, error.localizedDescription)
      }
    case ("forgetAccount", _):
      handed = nil
      TransferCheck.delete()
      do {
        try KeptAccount.shared.forget()
        replyHandler(nil, nil)
      } catch {
        replyHandler(nil, error.localizedDescription)
      }
    #if DEBUG
    case ("log", let text?):
      NSLog("[wallet page] %@", text)
      replyHandler(nil, nil)
    #endif
    default:
      replyHandler(nil, "unknown message")
    }
  }

  /// Replies with what `work` gives, or with why it failed.
  func answer(
    _ replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void,
    _ work: @escaping @MainActor () async throws -> Any?
  ) {
    Task {
      do {
        replyHandler(try await work(), nil)
      } catch {
        replyHandler(nil, error.localizedDescription)
      }
    }
  }

  /// The page never leaves its own origin; anything else is refused.
  func webView(
    _ webView: WKWebView,
    decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
  ) {
    let url = action.request.url
    let own = url?.scheme == EnginePageScheme.scheme && url?.host == EnginePageScheme.host
    #if DEBUG
    if !own { NSLog("[wallet page] refused navigation to %@", url?.absoluteString ?? "nil") }
    #endif
    decisionHandler(own ? .allow : .cancel)
  }

  /// A page that loads holds no account: after a sign-out, or after iOS ended the last one's
  /// process.
  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    pagesGone += 1
    loaded = false
    signer.credential = nil
    lifecycle.pageReplaced()
  }

  /// iOS kills a web view's process under memory pressure; the page boots again on its saved data.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    pagesGone += 1
    loaded = false
    lifecycle.pageReplaced()
    state = nil
    onState(nil)
    webView.load(URLRequest(url: EnginePageScheme.start))
  }
}
