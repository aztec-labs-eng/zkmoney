package money.zk.walletengine

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The bytes a phone key signs, against the vectors of the engine's parity test. The same on iOS
 * (`PhoneKeyAnswerTests.swift`).
 */
class PhoneKeyAnswerTest {
  private class Vector(
    val rpId: String,
    val challenge: String,
    val authenticatorData: String,
    val clientDataJSON: String,
  )

  private val vectors = listOf(
    Vector(
      rpId = "dev.zk.money",
      challenge = "14c75117361c21356afe36f680846533d449a88a9bdf6a5ef18e6594ac9d35e6",
      authenticatorData = "3a8177860ef01e05da5b2edad58937f1176f2a9e528430a229168ef4a671dfe80500000000",
      clientDataJSON = "7b2274797065223a22776562617574686e2e676574222c226368616c6c656e6765223a22464d6452467a5963495456715f6a62326749526c4d39524a71497162333270653859356c6c4b79644e6559222c226f726967696e223a2268747470733a2f2f6465762e7a6b2e6d6f6e6579227d",
    ),
    Vector(
      rpId = "zk.money",
      challenge = "136b258c7efab947ff73beccd3cd03a011cb8d1950591e61342cbb3e53a24f56",
      authenticatorData = "818ae6157ad70e498449e43e91f85bcf2b99a39e9143008728a712b5333567050500000000",
      clientDataJSON = "7b2274797065223a22776562617574686e2e676574222c226368616c6c656e6765223a224532736c6a4837367555665f6337374d303830446f42484c6a526c51575235684e437937506c4f69543159222c226f726967696e223a2268747470733a2f2f7a6b2e6d6f6e6579227d",
    ),
  )

  @Test
  fun `the authenticator data is a passkey's`() {
    for (vector in vectors) {
      val made = PhoneKeyAnswer.authenticatorData(vector.rpId)
      assertEquals(vector.rpId, vector.authenticatorData, made.toHex())
    }
  }

  @Test
  fun `the client data is a passkey's byte for byte`() {
    for (vector in vectors) {
      val made = PhoneKeyAnswer.clientDataJSON(vector.challenge.hexToBytes()!!, vector.rpId)
      assertEquals(vector.rpId, vector.clientDataJSON, made.toHex())
    }
  }

  @Test
  fun `the challenge sits where the account reads it`() {
    val challenge = vectors[0].challenge.hexToBytes()!!
    val made = PhoneKeyAnswer.clientDataJSON(challenge, vectors[0].rpId)
    assertEquals(challenge.base64url(), String(made.copyOfRange(36, 36 + 43), Charsets.UTF_8))
  }

  @Test
  fun `the key signs the authenticator data and the client data's hash`() {
    val signed = PhoneKeyAnswer.signed(byteArrayOf(1, 2), "{}".toByteArray())
    val hashOfBraces = "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
    assertEquals("0102$hashOfBraces", signed.toHex())
  }

  @Test
  fun `the page reads the answer as a passkey signature`() {
    val text = PhoneKeyAnswer.json(
      byteArrayOf(0x0a, 0xbc.toByte()), byteArrayOf(0x7b, 0x7d), byteArrayOf(0x30, 0x06),
    )
    val expected = """{"authenticatorData":"0abc","clientDataJSON":"7b7d","signature":"3006"}"""
    assertEquals(expected, text)
  }
}
