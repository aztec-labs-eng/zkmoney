import Foundation

/// What the app asks a passkey with, read from the `passkey.json` that the page's build writes
/// beside the page (internal-docs/mobile/README.md, "Signing in").
struct PasskeyRequest: Decodable {
  let rpId: String
  /// The wallet's two PRF salts, each named by the slot a passkey answers it in.
  let prfFirstSalt: [UInt8]
  let prfSecondSalt: [UInt8]

  /// Nil when the app was built without the page, or with a page whose file is not this shape.
  static let bundled: PasskeyRequest? = {
    guard let file = EnginePageScheme.bundled?.appendingPathComponent("passkey.json") else {
      return nil
    }
    do {
      return try JSONDecoder().decode(PasskeyRequest.self, from: Data(contentsOf: file))
    } catch {
      #if DEBUG
      NSLog("[wallet page] passkey.json: %@", String(describing: error))
      #endif
      return nil
    }
  }()
}
