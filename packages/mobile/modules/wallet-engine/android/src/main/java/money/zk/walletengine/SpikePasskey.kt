package money.zk.walletengine

import android.content.Context
import android.os.Build
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

/**
 * MOB-283 spike, never merged: a software passkey, since an emulator holds none. It answers in place
 * of Android's sheet, on an emulator only, and keeps its key in the emulator's preferences.
 */
internal object SpikePasskey {
  val on: Boolean = Build.HARDWARE == "ranchu" || Build.HARDWARE == "goldfish"

  private class Key(val id: ByteArray, val secret: ByteArray, val prf: ByteArray, val userHandle: ByteArray)

  private fun store(context: Context) = context.getSharedPreferences("zkm.spike.passkey", Context.MODE_PRIVATE)

  private fun held(context: Context): Key? {
    val text = store(context).getString("key", null) ?: return null
    val fields = JSONObject(text)
    fun bytes(name: String) = Base64.getDecoder().decode(fields.getString(name))
    return Key(bytes("id"), bytes("secret"), bytes("prf"), bytes("userHandle"))
  }

  fun ask(context: Context, request: PasskeyRequest): PasskeyPrompt.Asked? {
    val key = held(context) ?: return null
    val answer = sign(random(32), key, request)
      .put("credentialId", key.id.base64url())
      .put("attachment", "platform")
      .put("userHandle", key.userHandle.toHex())
      .put("prfFirst", prf(key, request.prfFirstSalt).toHex())
      .put("prfSecond", prf(key, request.prfSecondSalt).toHex())
    return PasskeyPrompt.Asked(answer.toString(), key.id, false)
  }

  fun create(context: Context, userHandle: ByteArray, request: PasskeyRequest): PasskeyPrompt.Asked {
    val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val key = Key(random(20), pair.private.encoded, random(32), userHandle)
    fun text(bytes: ByteArray) = Base64.getEncoder().encodeToString(bytes)
    store(context).edit().putString(
      "key",
      JSONObject().put("id", text(key.id)).put("secret", text(key.secret)).put("prf", text(key.prf))
        .put("userHandle", text(key.userHandle)).toString(),
    ).commit()
    val point = (pair.public as ECPublicKey).w
    // UP, UV, BE, BS, AT: a passkey that syncs. The provider's id is zero, which is unnamed.
    val data = sha256(request.rpId.toByteArray()) + bytes(0x5D, 0, 0, 0, 0) + ByteArray(16) +
      bytes(0, key.id.size) + key.id +
      bytes(0xA5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20) + word(point.affineX) +
      bytes(0x22, 0x58, 0x20) + word(point.affineY)
    val attestation = bytes(0xA3, 0x63) + "fmt".toByteArray() + bytes(0x64) + "none".toByteArray() + bytes(0x67) +
      "attStmt".toByteArray() + bytes(0xA0, 0x68) + "authData".toByteArray() + bytes(0x58, data.size) + data
    val answer = JSONObject()
      .put("credentialId", key.id.base64url())
      .put("attestationObject", attestation.toHex())
      .put("clientDataJSON", client("webauthn.create", random(32), request).toHex())
      .put("attachment", "platform")
      .put("prfFirst", prf(key, request.prfFirstSalt).toHex())
      .put("prfSecond", prf(key, request.prfSecondSalt).toHex())
    return PasskeyPrompt.Asked(answer.toString(), key.id, false)
  }

  fun sign(context: Context, hash: ByteArray, request: PasskeyRequest): String? =
    held(context)?.let { sign(hash, it, request).toString() }

  private fun sign(challenge: ByteArray, key: Key, request: PasskeyRequest): JSONObject {
    val data = sha256(request.rpId.toByteArray()) + bytes(0x1D, 0, 0, 0, 0)
    val client = client("webauthn.get", challenge, request)
    val signature = Signature.getInstance("SHA256withECDSA").run {
      initSign(KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(key.secret)))
      update(data + sha256(client))
      sign()
    }
    return JSONObject()
      .put("authenticatorData", data.toHex())
      .put("clientDataJSON", client.toHex())
      .put("signature", signature.toHex())
  }

  private fun client(type: String, challenge: ByteArray, request: PasskeyRequest) =
    """{"type":"$type","challenge":"${challenge.base64url()}","origin":"https://${request.rpId}"}""".toByteArray()

  private fun prf(key: Key, salt: ByteArray): ByteArray =
    Mac.getInstance("HmacSHA256").run {
      init(SecretKeySpec(key.prf, "HmacSHA256"))
      doFinal(sha256("WebAuthn PRF".toByteArray() + ByteArray(1) + salt))
    }

  private fun word(value: BigInteger): ByteArray {
    val raw = value.toByteArray().dropWhile { it == 0.toByte() }.toByteArray()
    return ByteArray(32 - raw.size) + raw
  }

  private fun bytes(vararg values: Int) = ByteArray(values.size) { values[it].toByte() }
  private fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)
  private fun random(count: Int) = ByteArray(count).also { SecureRandom().nextBytes(it) }
}
