#if DEBUG && targetEnvironment(simulator)
import CryptoKit
import UIKit

/// A P-256 key in the app's own storage that stands in for a passkey, so a sandbox build signs up,
/// logs in and pays on a simulator: iOS asks for no passkey under `localhost`. Its answers have the
/// shapes the page reads from a passkey (internal-docs/mobile/README.md, "Signing in"). It rests in
/// the clear, so it compiles only into a development build for a simulator, and it answers only a
/// `localhost` page on the sandbox. `test/release.test.ts` holds the app to that.
struct SoftwarePasskey: Codable {
  private let id: Data
  private let key: Data
  private let prfSeed: Data
  private let userName: String
  private let userHandle: Data

  /// Whether a page of the passkey domain `rpId` may use one. `answers` also checks the network.
  static func serves(_ rpId: String?) -> Bool { rpId == "localhost" }

  /// Whether a software passkey answers `request` in place of iOS: once the page has loaded, as
  /// only the page knows its network.
  @MainActor
  static func answers(_ request: PasskeyRequest) async throws -> Bool {
    guard serves(request.rpId) else { return false }
    let host = try WalletEngineModule.started()
    try await host.untilLoaded()
    let state = try JSONSerialization.jsonObject(with: Data((host.state ?? "{}").utf8))
    return (state as? [String: Any])?["network"] as? String == "sandbox"
  }

  /// `PasskeyPrompt.create`, for the sign-up's passkey.
  @MainActor
  static func create(
    userName: String, userHandle: Data, for request: PasskeyRequest, in window: UIWindow
  ) async throws -> PasskeyPrompt.Asked? {
    guard await pick("Create a software passkey?", ["Create @\(userName)"], in: window) != nil
    else { return nil }
    let key = P256.Signing.PrivateKey()
    let made = SoftwarePasskey(
      id: random(20), key: key.rawRepresentation, prfSeed: random(32), userName: userName,
      userHandle: userHandle)
    kept.append(made)
    var answer = made.prf(for: request)
    answer["credentialId"] = made.id.base64url
    answer["attestationObject"] = attestation(of: key.publicKey, made.id, for: request).hex
    answer["clientDataJSON"] = clientData("webauthn.create", over: random(32)).hex
    answer["attachment"] = "platform"
    return (try text(answer), made.id, false)
  }

  /// `PasskeyPrompt.ask`: the alert offers every software passkey, or `credential` alone.
  @MainActor
  static func ask(
    _ request: PasskeyRequest, allowing credential: Data?, in window: UIWindow
  ) async throws -> PasskeyPrompt.Asked? {
    guard let passkey = await offer("Log in with a software passkey", credential, in: window)
    else { return nil }
    var answer = try passkey.signature(over: random(32), for: request)
    answer.merge(passkey.prf(for: request)) { $1 }
    answer["credentialId"] = passkey.id.base64url
    answer["userHandle"] = passkey.userHandle.hex
    answer["attachment"] = "platform"
    return (try text(answer), passkey.id, false)
  }

  /// `PasskeyPrompt.sign`.
  @MainActor
  static func sign(
    _ hash: Data, with credential: Data, for request: PasskeyRequest, in window: UIWindow
  ) async throws -> String? {
    guard let passkey = await offer("Approve with a software passkey", credential, in: window)
    else { return nil }
    return try text(passkey.signature(over: hash, for: request))
  }

  private static let store = "money.zk.wallet.software-passkeys"

  /// Every software passkey on this simulator, the first made first.
  private static var kept: [SoftwarePasskey] {
    get {
      UserDefaults.standard.data(forKey: store)
        .flatMap { try? JSONDecoder().decode([SoftwarePasskey].self, from: $0) } ?? []
    }
    set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: store) }
  }

  /// The passkey the tester picked, of `credential` alone when one is named.
  @MainActor
  private static func offer(
    _ title: String, _ credential: Data?, in window: UIWindow
  ) async -> SoftwarePasskey? {
    let offered = kept.filter { credential == nil || $0.id == credential }
    return await pick(title, offered.map { "@\($0.userName)" }, in: window).map { offered[$0] }
  }

  /// The choice the tester tapped, or nil for Cancel, as when the person closes the passkey sheet.
  /// The alert has a window of its own, so a sheet the app is opening or closing can't drop it.
  @MainActor
  private static func pick(_ title: String, _ choices: [String], in window: UIWindow) async -> Int? {
    guard let scene = window.windowScene else { return nil }
    let front = UIWindow(windowScene: scene)
    front.windowLevel = .alert + 1
    front.rootViewController = UIViewController()
    front.isHidden = false
    defer { front.isHidden = true }
    return await withCheckedContinuation { picked in
      let alert = UIAlertController(
        title: title, message: choices.isEmpty ? "This simulator holds none." : nil,
        preferredStyle: .alert)
      for (index, choice) in choices.enumerated() {
        alert.addAction(
          UIAlertAction(title: choice, style: .default) { _ in picked.resume(returning: index) })
      }
      alert.addAction(
        UIAlertAction(title: "Cancel", style: .cancel) { _ in picked.resume(returning: nil) })
      front.rootViewController?.present(alert, animated: true)
    }
  }

  /// The page's `PasskeySignature` over `challenge`.
  private func signature(
    over challenge: Data, for request: PasskeyRequest
  ) throws -> [String: String] {
    let data = Self.authenticatorData(for: request, attested: nil)
    let client = Self.clientData("webauthn.get", over: challenge)
    let made = try P256.Signing.PrivateKey(rawRepresentation: key)
      .signature(for: data + Data(SHA256.hash(data: client)))
    return [
      "authenticatorData": data.hex, "clientDataJSON": client.hex,
      "signature": made.derRepresentation.hex,
    ]
  }

  /// The same two outputs for the wallet's salts each time, which derive the account's keys.
  private func prf(for request: PasskeyRequest) -> [String: String] {
    let output = { (salt: [UInt8]) in
      Data(HMAC<SHA256>.authenticationCode(for: Data(salt), using: SymmetricKey(data: prfSeed))).hex
    }
    return ["prfFirst": output(request.prfFirstSalt), "prfSecond": output(request.prfSecondSalt)]
  }

  /// WebAuthn's authenticator data: the domain's hash, the flags and a counter of 0. The flags say
  /// the user was present and verified, and the passkey is backed up, as one in iCloud Keychain is.
  private static func authenticatorData(for request: PasskeyRequest, attested: Data?) -> Data {
    let flags: UInt8 = 0x01 | 0x04 | 0x08 | 0x10 | (attested == nil ? 0 : 0x40)
    return Data(SHA256.hash(data: Data(request.rpId.utf8))) + [flags, 0, 0, 0, 0]
      + (attested ?? Data())
  }

  /// The CBOR attestation object `{fmt: "none", attStmt: {}, authData}` of a new passkey, whose
  /// provider id is all zeros and whose public key is in COSE's form.
  private static func attestation(
    of key: P256.Signing.PublicKey, _ id: Data, for request: PasskeyRequest
  ) -> Data {
    let point = key.rawRepresentation
    var cose = Data([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20])
    cose += point.prefix(32)
    cose += [0x22, 0x58, 0x20]
    cose += point.suffix(32)
    let attested = Data(count: 16) + [0, UInt8(id.count)] + id + cose
    let data = authenticatorData(for: request, attested: attested)
    var object = Data([0xa3, 0x63]) + Data("fmt".utf8)
    object += Data([0x64]) + Data("none".utf8)
    object += Data([0x67]) + Data("attStmt".utf8) + [0xa0]
    object += Data([0x68]) + Data("authData".utf8) + [0x58, UInt8(data.count)]
    return object + data
  }

  private static func clientData(_ type: String, over challenge: Data) -> Data {
    Data(
      #"{"type":"\#(type)","challenge":"\#(challenge.base64url)","origin":"https://localhost"}"#
        .utf8)
  }

  private static func random(_ count: Int) -> Data {
    Data((0..<count).map { _ in UInt8.random(in: .min ... .max) })
  }

  private static func text(_ fields: [String: String]) throws -> String {
    String(decoding: try JSONSerialization.data(withJSONObject: fields), as: UTF8.self)
  }
}
#endif
