package money.zk.walletengine

import java.security.MessageDigest

/**
 * What a phone key signs and answers in place of a passkey: the bytes a passkey of a domain signs
 * for a challenge, and the page's `PasskeySignature` around the signature. The account reads the
 * challenge at byte 36 of the client data and checks a P-256 signature over the authenticator data
 * and the client data's SHA-256. It has no Android types, so a JVM test checks it against the
 * vectors of the engine's parity test. iOS's `PhoneKeyAnswer.swift` builds the same bytes.
 */
internal object PhoneKeyAnswer {
  /** The SHA-256 of `rpId`, the flags of a present and verified user (0x05), a sign count of 0. */
  fun authenticatorData(rpId: String): ByteArray =
    sha256(rpId.toByteArray(Charsets.UTF_8)) + byteArrayOf(0x05, 0, 0, 0, 0)

  /**
   * The client data of a sign-in over `challenge` at `https://<rpId>`, as the page reads it: these
   * three keys in this order, with no spaces. Written by hand, so its bytes never depend on a JSON
   * encoder.
   */
  fun clientDataJSON(challenge: ByteArray, rpId: String): ByteArray =
    """{"type":"webauthn.get","challenge":"${challenge.base64url()}","origin":"https://$rpId"}"""
      .toByteArray(Charsets.UTF_8)

  /** What the phone key signs: the authenticator data, then the client data's SHA-256. */
  fun signed(authenticatorData: ByteArray, clientDataJSON: ByteArray): ByteArray =
    authenticatorData + sha256(clientDataJSON)

  /**
   * The page's `PasskeySignature` in JSON, bytes as lowercase hex, with `signature` in DER as the
   * Keystore gives it. Hex needs no escaping, so the text is written by hand.
   */
  fun json(authenticatorData: ByteArray, clientDataJSON: ByteArray, signature: ByteArray): String =
    listOf(
      "authenticatorData" to authenticatorData,
      "clientDataJSON" to clientDataJSON,
      "signature" to signature,
    ).joinToString(",", "{", "}") { (name, bytes) -> "\"$name\":\"${bytes.toHex()}\"" }

  private fun sha256(bytes: ByteArray): ByteArray =
    MessageDigest.getInstance("SHA-256").digest(bytes)
}
