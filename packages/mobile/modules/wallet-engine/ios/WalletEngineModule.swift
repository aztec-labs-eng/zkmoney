import ActivityKit
import ExpoModulesCore
import UIKit

public final class WalletEngineModule: Module {
  /// One for the process. Reloading the app's JavaScript makes a new module, and a second page
  /// could not open the PXE's data while the first holds it.
  @MainActor private static var host: EngineHost?

  public func definition() -> ModuleDefinition {
    Name("WalletEngine")

    Events("onState", "onStores", "onWorkStalled", "onWorkEnded", "onProvedPart", "onWorkHeld")

    /// Starts the page if it is not running. Resolves with the page's last state, as JSON, or nil.
    AsyncFunction("start") { @MainActor [weak self] () async throws -> String? in
      let window = Self.keyWindow()
      let host = try Self.host ?? Self.makeHost(in: window)
      if let window { host.attach(to: window) }
      host.onState = { [weak self] json in self?.sendEvent("onState", ["state": json]) }
      host.onStores = { [weak self] json in self?.sendEvent("onStores", ["values": json]) }
      host.lifecycle.onStalled = { [weak self] in self?.sendEvent("onWorkStalled") }
      host.lifecycle.onEnded = { [weak self] sent in self?.sendEvent("onWorkEnded", ["sent": sent]) }
      host.lifecycle.onProvedPart = { [weak self] in self?.sendEvent("onProvedPart") }
      host.lifecycle.onHeld = { [weak self] held in self?.sendEvent("onWorkHeld", ["held": held]) }
      return host.state
    }

    AsyncFunction("request") {
      @MainActor (method: String, params: String) async throws -> String in
      // A release build signs in through `signInWithPasskey`, `openKeptAccount` and
      // `signInWithPhoneKey` alone, and creates a passkey through `requestCreating` alone, so its
      // JavaScript never holds a passkey's answer, the key the phone kept or a phone key's secret.
      #if !DEBUG
      if Self.recorded.contains(method) {
        throw Exception(
          name: "WalletEngineRefused",
          description: "Only a passkey sheet's answer reaches \(method).")
      }
      #endif
      let host = try Self.started()
      guard method == "signIn" else {
        return try await host.request(method: method, params: params)
      }
      // A development build's recorded answer, which may come while the page loads, as a
      // passkey's may.
      try await host.untilLoaded()
      let reply = try await host.request(method: method, params: params)
      let answer = try? JSONSerialization.jsonObject(with: Data(params.utf8)) as? [String: Any]
      if let credential = answer?["credentialId"] as? String { Self.remember(reply, credential) }
      return reply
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
      let (reply, created, unverified) = try await host.creator.approving {
        try await host.request(method: method, params: params)
      }
      // A sign-up that failed after its passkey tries again with that passkey, which the page
      // doesn't create again.
      let signingUp = method == "signUp"
      let credential = created ?? (signingUp ? Self.signUpPasskey : nil)
      if signingUp { Self.signUpPasskey = Self.accepted(reply) ? nil : credential }
      // The page creates a passkey only while no account is signed in, and the account that
      // follows opens with it. A sign-up's account is the one the phone remembers.
      if Self.accepted(reply), let credential {
        host.signer.credential = credential
        if signingUp { Self.remember(reply, credential.base64url, signingUp: true) }
      }
      // iOS refused the passkey before any sheet came up, and the page failed without one: the
      // request fails with that refusal's code, which the app's JavaScript reads.
      if unverified, !Self.accepted(reply) { throw PasskeyUnverifiedException() }
      return reply
    }

    /// A backup passkey the user has just chosen to add: the page may have iOS create one passkey
    /// on a security key or in another password manager while the request runs, and read it once.
    /// The sign-up passkey keeps signing, and the phone remembers no account by the backup.
    AsyncFunction("requestBackupPasskey") {
      @MainActor (method: String, params: String) async throws -> String in
      let host = try Self.started()
      guard Self.backupCreating.contains(method) else {
        throw Exception(
          name: "WalletEngineRefused", description: "\(method) creates no backup passkey.")
      }
      let (reply, _, unverified) = try await host.creator.approving(backup: true) {
        try await host.request(method: method, params: params)
      }
      // iOS refused the backup before any sheet came up, and the page failed without one: the
      // request fails with that refusal's code, as a sign-up's does.
      if unverified, !Self.accepted(reply) { throw PasskeyUnverifiedException() }
      return reply
    }

    /// Where this phone can make a backup passkey now: `securityKey`, `manager`.
    Function("backupPasskeyPlaces") { () -> [String] in
      PasskeyCreator.backupPlaces
    }

    /// A choice the user has just confirmed: the page may have the phone make one phone key while
    /// the request runs. The key's secret goes from the Keychain to the page, never to JavaScript.
    AsyncFunction("requestPhoneKey") {
      @MainActor (method: String, params: String) async throws -> String in
      let host = try Self.started()
      guard Self.phoneKeyMaking.contains(method) else {
        throw Exception(
          name: "WalletEngineRefused", description: "\(method) makes no phone key.")
      }
      return try await host.phoneKeys.approving {
        try await host.request(method: method, params: params)
      }
    }

    /// Whether this phone can make a phone key: it has a Secure Enclave, and Face ID or Touch ID
    /// set up that the app may use.
    Function("phoneKeyAvailable") { () -> Bool in
      PhoneKey.available()
    }

    /// The bundled page's passkey domain, nil when it names none.
    Function("passkeyDomain") { () -> String? in
      PasskeyRequest.bundled?.rpId
    }

    /// The accounts the phone remembers,
    /// `[{ tag, credentialId, registering?, passkeys?, phoneKeySlot? }]` in
    /// JSON, the last used first. Read at once, so the app can offer them on its first frame.
    Function("rememberedAccounts") { () -> String in
      RememberedAccount.json(RememberedAccount.read()) ?? "[]"
    }

    /// The passkeys the phone has seen on a security key, by id in base64url. Read at once.
    Function("securityKeyPasskeys") { () -> [String] in
      SecurityKeyPasskeys.all().map(\.base64url)
    }

    /// Forgets the account whose last used passkey is `credentialId`. The key the phone kept is the
    /// last used account's, so it goes with that account.
    Function("forgetRememberedAccount") { (credentialId: String) in
      let remembered = RememberedAccount.read()
      if remembered.first?.credentialId == credentialId {
        Task { @MainActor in
          TransferCheck.delete()
          TransferCheck.forgetPush()
        }
        try? KeptAccount.shared.forget()
      }
      RememberedAccount.write(RememberedAccount.removing(credentialId, from: remembered))
    }

    /// The account `tag` has registered its @tag, so the way in lists it with the others.
    Function("rememberRegistered") { (tag: String) in
      RememberedAccount.write(RememberedAccount.registered(tag, in: RememberedAccount.read()))
    }

    /// The passkey ids of the remembered accounts this phone's phone key opens now,
    /// `[credentialId]` in JSON, the last used first. Read off the main thread with no sheet: an
    /// account whose key can't be read is left out.
    AsyncFunction("phoneKeySignIns") { () -> String in
      let ids = RememberedAccount.phoneKeySignIns(RememberedAccount.read()) {
        PhoneKey.state($0) == .ready
      }
      return (try? JSONEncoder().encode(ids)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
    }

    /// Whether the phone keeps an account that opens with Face ID or Touch ID. Read at once, so the
    /// launch knows whether to show the passkey sheet.
    Function("keepsAccount") { () -> Bool in
      KeptAccount.shared.keeps()
    }

    /// How this phone checks its owner, `{ kind, ready }`, or nil without Face ID or Touch ID.
    Function("unlockMethod") { () -> [String: Any]? in
      UnlockMethod.current()
    }

    /// Asks for Face ID or Touch ID once the app is in front, then hands the account the phone kept
    /// to the page's `reopen`, once the page has loaded: the account opens without its passkey, and
    /// its passkey signs its payments. `{ outcome, reply }`: `opened` with the page's reply, or
    /// `none`, `cancelled`, `fallback` or `invalidated`. The kept key goes from the Keychain to the
    /// page, never to JavaScript.
    AsyncFunction("openKeptAccount") { @MainActor () async throws -> [String: String] in
      let host = try Self.started()
      await Self.untilActive()
      let record: String
      switch try await KeptAccount.shared.open() {
      case .record(let opened): record = opened
      case .none: return ["outcome": "none"]
      case .cancelled: return ["outcome": "cancelled"]
      case .fallback: return ["outcome": "fallback"]
      case .invalidated: return ["outcome": "invalidated"]
      }
      try await host.untilLoaded()
      let reply = try await host.request(method: "reopen", params: record)
      if Self.accepted(reply), let id = KeptAccount.credential(in: record),
        let credential = Data(base64url: id)
      {
        host.signer.credential = credential
        Self.remember(reply, id)
      }
      return ["outcome": "opened", "reply": reply]
    }

    /// The look the app's Settings picked, as the app wrote it in JSON, or nil. Read at once, so the
    /// app draws it on its first frame.
    Function("appearance") { () -> String? in
      AppearanceChoice.read()
    }

    /// Keeps the look the app's Settings picked, so the next launch opens in its theme.
    Function("setAppearance") { (json: String) throws in
      guard AppearanceChoice.write(json) else {
        throw Exception(
          name: "WalletEngineRefused", description: "The appearance to keep is not a JSON object.")
      }
    }

    /// TEST ONLY: how often the background task asks to check for payments, in minutes, as Settings
    /// picked.
    Function("checkEvery") { () -> Int in
      TransferCheck.every
    }

    /// TEST ONLY: keeps how often the background task asks to check, from the app's next leave.
    Function("setCheckEvery") { (minutes: Int) throws in
      guard (1...1440).contains(minutes) else {
        throw Exception(
          name: "WalletEngineRefused", description: "The check interval must be 1 to 1440 minutes.")
      }
      TransferCheck.every = minutes
    }

    /// The app's version and build number, from its bundle.
    Function("appVersion") { () -> [String: String] in
      AppVersion.bundled.fields
    }

    /// What the system's Live Activity says of the page's work while it runs, how it ended once it
    /// has an `outcome`, or nil once the app has nothing to say (`AppLifecycle.describeWork`).
    Function("describeWork") { (words: WorkWords?) in
      let described = words.map {
        BackgroundTask.Words(
          title: $0.title, subtitle: $0.subtitle, done: Int64($0.done), total: Int64($0.total),
          stalled: $0.stalled,
          bar: .init(
            marks: $0.bar.marks.map(Int64.init),
            steps: $0.bar.steps.map { .init(front: $0.front, away: $0.away, parts: $0.parts) },
            waitingEnd: Int64($0.bar.waitingEnd), tail: Int64($0.bar.tail)),
          waiting: $0.waiting)
      }
      let outcome = words?.outcome
      Task { @MainActor in
        guard let lifecycle = Self.host?.lifecycle else { return }
        guard let described, outcome == nil else {
          return lifecycle.describedWorkEnded(described, succeeded: outcome == "sent")
        }
        lifecycle.describeWork(described)
      }
    }

    /// How long each payment step took on this phone, as the app keeps it (`workPace.ts`).
    Function("workPace") { () -> String? in
      UserDefaults.standard.string(forKey: Self.workPaceKey)
    }

    Function("setWorkPace") { (json: String) in
      UserDefaults.standard.set(json, forKey: Self.workPaceKey)
    }

    /// Whether iOS lets the app show Live Activities, where a payment shows while the app is away.
    Function("canShowWork") { () -> Bool in
      ActivityAuthorizationInfo().areActivitiesEnabled
    }

    /// Opens the app's page in iOS Settings, where only the person turns Live Activities on or off.
    Function("changeShowingWork") {
      guard let settings = URL(string: UIApplication.openSettingsURLString) else { return }
      Task { @MainActor in UIApplication.shared.open(settings) }
    }

    /// TEST ONLY: whether transfer-check's silent pushes are on (TransferCheck.swift). Nil when the
    /// build names no push server, so Settings shows no switch.
    Function("backgroundChecks") { () -> Bool? in TransferCheck.pushOn }

    /// TEST ONLY: turns them on, which registers this iPhone with the push server, or off.
    Function("setBackgroundChecks") { (on: Bool) in
      Task { @MainActor in TransferCheck.setPush(on) }
    }

    /// Asks iOS for a passkey and hands its answer to the page's `signIn`. Nil when the user
    /// dismissed the sheet. With `credentialId`, base64url, iOS offers that passkey alone. The
    /// page may still be loading: the answer waits for it.
    AsyncFunction("signInWithPasskey") {
      @MainActor (credentialId: String?) async throws -> String? in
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
      let allowed = try credentialId.map { id in
        guard let credential = Data(base64url: id) else {
          throw Exception(
            name: "WalletEngineRefused", description: "\(id) is not a passkey's id in base64url.")
        }
        return credential
      }
      let prompt = PasskeyPrompt(window: window)
      let onSecurityKey = allowed.map { SecurityKeyPasskeys.holds($0) } ?? false
      // The last used passkey of a remembered account answered here, so the phone knows whether it
      // is on a key. Another one, which the log-in sheet offers, may be on a key it never saw.
      let unseen = credentialId.map { id in
        !RememberedAccount.read().contains { $0.credentialId == id }
      } ?? false
      guard
        let asked = try await prompt.ask(
          request, allowing: allowed, onSecurityKey: onSecurityKey, unseen: unseen)
      else { return nil }
      if asked.onSecurityKey { SecurityKeyPasskeys.remember(asked.credential) }
      try await host.untilLoaded()
      let reply = try await host.request(method: "signIn", params: asked.answer)
      // The passkey of the account the page holds signs its payments. A sign-in the page
      // refused leaves the account it held, and its passkey, as they were.
      if Self.accepted(reply) { host.signer.credential = asked.credential }
      Self.remember(reply, asked.credential.base64url)
      return reply
    }

    /// Asks for Face ID or Touch ID once the app is in front, then hands the phone key of the
    /// remembered account whose passkey is `credentialId`, with its secret, to the page's
    /// `phoneKeySignIn`, once the page has loaded: the account opens with its phone key, and its
    /// passkey signs its payments. Nil when the person closed the sheet. The secret goes from the
    /// Keychain to the page, never to JavaScript.
    AsyncFunction("signInWithPhoneKey") {
      @MainActor (credentialId: String) async throws -> String? in
      let host = try Self.started()
      guard let found = RememberedAccount.withPhoneKey(credentialId, in: RememberedAccount.read())
      else { throw PhoneKeyMissingException() }
      guard let credential = Data(base64url: credentialId) else {
        throw Exception(
          name: "WalletEngineRefused",
          description: "\(credentialId) is not a passkey's id in base64url.")
      }
      await Self.untilActive()
      let reason = Self.phoneKeySignInReason(found.account.tag)
      guard let key = try await PhoneKey.open(found.slot, reason: reason) else { return nil }
      let params = try JSONSerialization.data(withJSONObject: [
        "tag": found.account.tag,
        "credentialId": credentialId,
        "phoneKey": [
          "credentialId": key.credentialId, "pubkey": key.pubkey, "secret": key.secret,
        ],
      ])
      try await host.untilLoaded()
      let reply = try await host.request(
        method: "phoneKeySignIn", params: String(decoding: params, as: UTF8.self))
      // The remembered passkey signs the account's payments, and stays the one the phone
      // remembers it by.
      if Self.accepted(reply) {
        host.signer.credential = credential
        Self.remember(reply, credentialId)
      }
      return reply
    }
  }

  /// Where `setWorkPace` keeps the pace the app learned. `.proving` drops the times learned before
  /// proving was timed from Proving privately, which held the passkey's wait.
  private static let workPaceKey = "zkm.workPace.proving"
  /// The page's requests that create a passkey (`CreatingMethod` in its protocol).
  private static let creating: Set<String> = ["createPasskey", "signUp"]
  /// The page's requests that make a phone key (`PhoneKeyMethod` in its protocol).
  private static let phoneKeyMaking: Set<String> = ["signUpAction", "keyAddCreate"]
  /// The page's requests that create a backup passkey (`BackupPasskeyMethod` in its protocol).
  private static let backupCreating: Set<String> = ["signUpAction", "keyAddCreate"]
  /// The passkey a sign-up created whose account the page has not opened yet.
  @MainActor private static var signUpPasskey: Data?
  /// The page's requests that take a recorded passkey answer, the key the phone kept or a phone
  /// key's secret, which a release build refuses from JavaScript.
  private static let recorded: Set<String> = [
    "signIn", "createPasskeyFromRecord", "reopen", "phoneKeySignIn",
  ]
  /// What iOS shows under Touch ID while the phone key opens the account `tag`. Face ID shows the
  /// app's own words.
  private static func phoneKeySignInReason(_ tag: String) -> String { "Log in as @\(tag)" }

  /// Remembers the account a sign-in or a sign-up by `credential` opened, as its reply says.
  private static func remember(_ reply: String, _ credential: String, signingUp: Bool = false) {
    RememberedAccount.write(
      RememberedAccount.after(
        reply: reply, credentialId: credential, signingUp: signingUp,
        remembered: RememberedAccount.read()))
  }

  /// Whether the page's reply, an `EngineReply`, says the request went through.
  static func accepted(_ reply: String) -> Bool {
    let fields = try? JSONSerialization.jsonObject(with: Data(reply.utf8)) as? [String: Any]
    return fields?["ok"] as? Bool == true
  }

  @MainActor
  static func started() throws -> EngineHost {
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

  /// Returns once the app is in front: Face ID asks nothing of an app in the background, as when
  /// iOS replaced the page while the app was away.
  @MainActor
  private static func untilActive() async {
    let active = NotificationCenter.default.notifications(
      named: UIApplication.didBecomeActiveNotification)
    guard UIApplication.shared.applicationState != .active else { return }
    for await _ in active { return }
  }

  @MainActor
  private static func keyWindow() -> UIWindow? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
  }
}

/// The bar in `WorkWords`, as `BackgroundTask.Bar` holds it.
struct WorkBarRecord: Record {
  @Field var marks: [Int] = [0]
  @Field var steps: [WorkBarStep] = []
  @Field var waitingEnd: Int = 0
  @Field var tail: Int = 0
}

/// One step of `WorkBarRecord`, as `BackgroundTask.Step` holds it.
struct WorkBarStep: Record {
  @Field var front: Double = 0
  @Field var away: Double = 0
  @Field var parts: Int? = nil
}

/// What `describeWork` takes from JavaScript: the Live Activity's words, how many of the work's
/// `total` steps are `done`, and once it ended, its `outcome`, "sent" or "failed".
struct WorkWords: Record {
  @Field var title: String = ""
  @Field var subtitle: String = ""
  @Field var done: Int = 0
  @Field var total: Int = 0
  @Field var outcome: String? = nil
  @Field var stalled: String? = nil
  /// The bar the app drew from how long each step usually takes on this phone.
  @Field var bar = WorkBarRecord()
  /// The first step waits on the network or the passkey, before its work starts.
  @Field var waiting: Bool = false
}
