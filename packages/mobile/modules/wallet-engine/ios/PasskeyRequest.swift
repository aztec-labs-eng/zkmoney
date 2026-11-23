import Foundation

/// What the app asks a passkey with, as the engine gives it at start.
struct PasskeyRequest: Decodable {
  let rpId: String
  /// The wallet's two PRF salts, each named by the slot a passkey answers it in.
  let prfFirstSalt: [UInt8]
  let prfSecondSalt: [UInt8]

  /// Set by the engine when it starts; nil before, so no passkey is asked.
  nonisolated(unsafe) static var bundled: PasskeyRequest?
}
