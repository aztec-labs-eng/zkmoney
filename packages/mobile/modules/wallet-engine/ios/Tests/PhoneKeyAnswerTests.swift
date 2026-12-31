import XCTest

@testable import WalletEngine

/// The bytes a phone key signs, against the vectors of the engine's parity test. The same on
/// Android (`PhoneKeyAnswerTest.kt`).
final class PhoneKeyAnswerTests: XCTestCase {
  private struct Vector {
    let rpId: String
    let challenge: String
    let authenticatorData: String
    let clientDataJSON: String
  }

  private let vectors = [
    Vector(
      rpId: "dev.zk.money",
      challenge: "14c75117361c21356afe36f680846533d449a88a9bdf6a5ef18e6594ac9d35e6",
      authenticatorData:
        "3a8177860ef01e05da5b2edad58937f1176f2a9e528430a229168ef4a671dfe80500000000",
      clientDataJSON:
        "7b2274797065223a22776562617574686e2e676574222c226368616c6c656e6765223a22464d6452467a5963495456715f6a62326749526c4d39524a71497162333270653859356c6c4b79644e6559222c226f726967696e223a2268747470733a2f2f6465762e7a6b2e6d6f6e6579227d"
    ),
    Vector(
      rpId: "zk.money",
      challenge: "136b258c7efab947ff73beccd3cd03a011cb8d1950591e61342cbb3e53a24f56",
      authenticatorData:
        "818ae6157ad70e498449e43e91f85bcf2b99a39e9143008728a712b5333567050500000000",
      clientDataJSON:
        "7b2274797065223a22776562617574686e2e676574222c226368616c6c656e6765223a224532736c6a4837367555665f6337374d303830446f42484c6a526c51575235684e437937506c4f69543159222c226f726967696e223a2268747470733a2f2f7a6b2e6d6f6e6579227d"
    ),
  ]

  /// `hex`'s bytes.
  private func bytes(_ hex: String) -> Data {
    Data(stride(from: 0, to: hex.count, by: 2).map {
      let start = hex.index(hex.startIndex, offsetBy: $0)
      return UInt8(hex[start..<hex.index(start, offsetBy: 2)], radix: 16)!
    })
  }

  func testTheAuthenticatorDataIsAPasskeys() {
    for vector in vectors {
      // A passkey's authenticator data starts with the domain's SHA-256.
      let rpIdHash = bytes(vector.authenticatorData).prefix(32)
      let made = PhoneKeyAnswer.authenticatorData(rpIdHash: rpIdHash)
      XCTAssertEqual(PhoneKeyAnswer.hex(made), vector.authenticatorData, vector.rpId)
    }
  }

  func testTheClientDataIsAPasskeysByteForByte() {
    for vector in vectors {
      let made = PhoneKeyAnswer.clientDataJSON(
        challenge: bytes(vector.challenge), rpId: vector.rpId)
      XCTAssertEqual(PhoneKeyAnswer.hex(made), vector.clientDataJSON, vector.rpId)
    }
  }

  func testTheChallengeSitsWhereTheAccountReadsIt() {
    let challenge = bytes(vectors[0].challenge)
    let made = PhoneKeyAnswer.clientDataJSON(challenge: challenge, rpId: vectors[0].rpId)
    let read = String(decoding: made.dropFirst(36).prefix(43), as: UTF8.self)
    XCTAssertEqual(read, PhoneKeyAnswer.base64url(challenge))
  }

  func testThePageReadsTheAnswerAsAPasskeySignature() throws {
    let text = PhoneKeyAnswer.json(
      authenticatorData: Data([0x0a, 0xbc]), clientDataJSON: Data([0x7b, 0x7d]),
      signature: Data([0x30, 0x06]))
    XCTAssertEqual(
      text, #"{"authenticatorData":"0abc","clientDataJSON":"7b7d","signature":"3006"}"#)
    let fields = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: String]
    XCTAssertEqual(
      fields, ["authenticatorData": "0abc", "clientDataJSON": "7b7d", "signature": "3006"])
  }
}
