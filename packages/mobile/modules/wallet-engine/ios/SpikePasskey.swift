#if targetEnvironment(simulator)
import CryptoKit
import Foundation

/// MOB-283 spike, never merged: a software passkey, since a simulator holds none. It answers in place
/// of iOS's sheet, on a simulator only, and keeps its key in the simulator's defaults.
enum SpikePasskey {
  private struct Key: Codable {
    let id: Data
    let secret: Data
    let prf: Data
    let userHandle: Data
  }

  private static let slot = "zkm.spike.passkey"

  private static var held: Key? {
    UserDefaults.standard.data(forKey: slot).flatMap { try? JSONDecoder().decode(Key.self, from: $0) }
  }

  static func ask(_ request: PasskeyRequest) throws -> (answer: String, credential: Data)? {
    guard let key = held else { return nil }
    var answer = try sign(random(32), with: key, for: request)
    answer["credentialId"] = key.id.base64url
    answer["attachment"] = "platform"
    answer["userHandle"] = hex(key.userHandle)
    answer["prfFirst"] = hex(prf(key, request.prfFirstSalt))
    answer["prfSecond"] = hex(prf(key, request.prfSecondSalt))
    return (try text(answer), key.id)
  }

  static func create(userHandle: Data, for request: PasskeyRequest) throws
    -> (answer: String, credential: Data)
  {
    let secret = P256.Signing.PrivateKey()
    let key = Key(id: random(20), secret: secret.rawRepresentation, prf: random(32), userHandle: userHandle)
    UserDefaults.standard.set(try JSONEncoder().encode(key), forKey: slot)
    let point = secret.publicKey.rawRepresentation
    // UP, UV, BE, BS, AT: a passkey that syncs. The provider's id is zero, which is unnamed.
    var data = Data(SHA256.hash(data: Data(request.rpId.utf8)))
    data += Data([0x5D, 0, 0, 0, 0])
    data += Data(count: 16)
    data += Data([0, UInt8(key.id.count)])
    data += key.id
    data += Data([0xA5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20])
    data += Data(point.prefix(32))
    data += Data([0x22, 0x58, 0x20])
    data += Data(point.suffix(32))
    var attestation = Data([0xA3, 0x63])
    attestation += Data("fmt".utf8)
    attestation += Data([0x64])
    attestation += Data("none".utf8)
    attestation += Data([0x67])
    attestation += Data("attStmt".utf8)
    attestation += Data([0xA0, 0x68])
    attestation += Data("authData".utf8)
    attestation += Data([0x58, UInt8(data.count)])
    attestation += data
    let answer = [
      "credentialId": key.id.base64url,
      "attestationObject": hex(attestation),
      "clientDataJSON": hex(client("webauthn.create", random(32), request)),
      "attachment": "platform",
      "prfFirst": hex(prf(key, request.prfFirstSalt)),
      "prfSecond": hex(prf(key, request.prfSecondSalt)),
    ]
    return (try text(answer), key.id)
  }

  static func sign(_ hash: Data, for request: PasskeyRequest) throws -> String? {
    guard let key = held else { return nil }
    return try text(sign(hash, with: key, for: request))
  }

  private static func sign(_ challenge: Data, with key: Key, for request: PasskeyRequest) throws
    -> [String: String]
  {
    let data = Data(SHA256.hash(data: Data(request.rpId.utf8))) + Data([0x1D, 0, 0, 0, 0])
    let client = client("webauthn.get", challenge, request)
    let secret = try P256.Signing.PrivateKey(rawRepresentation: key.secret)
    let signature = try secret.signature(for: data + Data(SHA256.hash(data: client)))
    return [
      "authenticatorData": hex(data),
      "clientDataJSON": hex(client),
      "signature": hex(signature.derRepresentation),
    ]
  }

  private static func client(_ type: String, _ challenge: Data, _ request: PasskeyRequest) -> Data {
    Data(
      #"{"type":"\#(type)","challenge":"\#(challenge.base64url)","origin":"https://\#(request.rpId)"}"#
        .utf8)
  }

  private static func prf(_ key: Key, _ salt: [UInt8]) -> Data {
    let input = Data(SHA256.hash(data: Data("WebAuthn PRF".utf8) + Data([0]) + Data(salt)))
    return Data(HMAC<SHA256>.authenticationCode(for: input, using: SymmetricKey(data: key.prf)))
  }

  private static func random(_ count: Int) -> Data {
    Data((0..<count).map { _ in UInt8.random(in: .min ... .max) })
  }

  private static func hex(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
  }

  private static func text(_ fields: [String: String]) throws -> String {
    String(decoding: try JSONSerialization.data(withJSONObject: fields), as: UTF8.self)
  }
}
#endif
