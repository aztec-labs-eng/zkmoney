import Foundation

/// What a phone key signs and answers in place of a passkey: the bytes a passkey of a domain signs
/// for a challenge, and the page's `PasskeySignature` around the signature. The account reads the
/// challenge at byte 36 of the client data and checks a P-256 signature over the authenticator data
/// and the client data's SHA-256. It uses Foundation alone, so a test checks it against the
/// vectors of the engine's parity test. Android's `PhoneKeyAnswer.kt` builds the same bytes.
enum PhoneKeyAnswer {
  /// `rpIdHash`, the SHA-256 of the domain, then the flags of a present and verified user (0x05)
  /// and a sign count of 0.
  static func authenticatorData(rpIdHash: Data) -> Data {
    rpIdHash + Data([0x05, 0, 0, 0, 0])
  }

  /// The client data of a sign-in over `challenge` at `https://<rpId>`, as the page reads it:
  /// these three keys in this order, with no spaces. Written by hand, so its bytes never depend on
  /// a JSON encoder.
  static func clientDataJSON(challenge: Data, rpId: String) -> Data {
    let challenge = base64url(challenge)
    return Data(
      #"{"type":"webauthn.get","challenge":"\#(challenge)","origin":"https://\#(rpId)"}"#.utf8)
  }

  /// The page's `PasskeySignature` in JSON, bytes as lowercase hex, with `signature` in DER as the
  /// Secure Enclave gives it. Hex needs no escaping, so the text is written by hand.
  static func json(authenticatorData: Data, clientDataJSON: Data, signature: Data) -> String {
    let fields = [
      ("authenticatorData", authenticatorData), ("clientDataJSON", clientDataJSON),
      ("signature", signature),
    ]
    return "{" + fields.map { #""\#($0.0)":"\#(hex($0.1))""# }.joined(separator: ",") + "}"
  }

  /// `bytes` as lowercase hex, as the page reads bytes.
  static func hex(_ bytes: Data) -> String {
    bytes.map { String(format: "%02x", $0) }.joined()
  }

  /// `bytes` as base64url with no padding, as a passkey's credential id and challenge are written.
  static func base64url(_ bytes: Data) -> String {
    bytes.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
