package money.zk.walletengine

import javax.crypto.Cipher
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The kept account over a phone's Keystore and its strong fingerprints and faces. The rules are the
 * same on iOS (`KeptAccountTests.swift`).
 */
class KeptAccountTest {
  private val record = """{"version":1,"msk":"0x0a","tag":"ada","credentialId":"a1"}"""

  /** The Keystore and the file it seals. */
  private class Phone : KeptAccountVault {
    var saved: ByteArray? = null
    /** Android made the key unusable: a fingerprint or face was added, or all were removed. */
    var invalidated = false
    /** The cipher opened nothing, as for a file cut short. */
    var unreadable = false
    val cipher: Cipher = Cipher.getInstance("AES/GCM/NoPadding")

    override fun exists() = saved != null
    override fun opener() = if (invalidated) null else cipher
    override fun open(opener: Cipher) = if (unreadable || opener !== cipher) null else saved
    override fun write(data: ByteArray) {
      saved = data
      invalidated = false
    }
    override fun delete() {
      saved = null
    }
  }

  private val phone = Phone()
  private var ready = true
  private val kept = KeptAccount(phone) { ready }
  private val checks = mutableListOf<Cipher>()

  private fun open(answer: UnlockCheck = UnlockCheck.PASSED) = runBlocking {
    kept.open { cipher ->
      checks += cipher
      answer
    }
  }

  @Test
  fun keepsTheAccountUntilForgotten() {
    assertFalse(kept.keeps())
    kept.keep(record)
    assertTrue(kept.keeps())
    assertEquals(KeptOpening.Record(record), open())
    kept.forget()
    assertFalse(kept.keeps())
    assertEquals(KeptOpening.None, open())
  }

  @Test
  fun theCheckRunsOnTheRecordsOwnCipher() {
    kept.keep(record)
    open()
    assertEquals(listOf(phone.cipher), checks)
  }

  @Test
  fun noCheckRunsWhenNothingIsKept() {
    assertEquals(KeptOpening.None, open())
    assertTrue(checks.isEmpty())
  }

  @Test
  fun aKeepReplacesTheAccountKeptBefore() {
    kept.keep(record)
    kept.keep("""{"credentialId":"b2"}""")
    assertEquals(KeptOpening.Record("""{"credentialId":"b2"}"""), open())
  }

  @Test
  fun aClosedCheckKeepsTheAccountForTheNextTry() {
    kept.keep(record)
    assertEquals(KeptOpening.Cancelled, open(UnlockCheck.CANCELLED))
    assertTrue(kept.keeps())
    assertEquals(KeptOpening.Record(record), open())
  }

  @Test
  fun choosingThePasskeyKeepsTheAccount() {
    kept.keep(record)
    assertEquals(KeptOpening.Fallback, open(UnlockCheck.FALLBACK))
    assertTrue(kept.keeps())
  }

  @Test
  fun aPhoneThatCannotCheckNowForgetsTheAccount() {
    kept.keep(record)
    assertEquals(KeptOpening.None, open(UnlockCheck.UNAVAILABLE))
    assertNull(phone.saved)
  }

  @Test
  fun aNewFingerprintForgetsTheAccountWithoutACheck() {
    kept.keep(record)
    phone.invalidated = true
    assertEquals(KeptOpening.Invalidated, open())
    assertTrue(checks.isEmpty())
    assertNull(phone.saved)
  }

  @Test
  fun aRecordTheCipherNoLongerOpensIsDeleted() {
    kept.keep(record)
    phone.unreadable = true
    assertEquals(KeptOpening.Invalidated, open())
    assertNull(phone.saved)
  }

  @Test
  fun aPhoneWithNoFingerprintOrFaceKeepsNone() {
    kept.keep(record)
    ready = false
    assertThrows(IllegalStateException::class.java) { kept.keep(record) }
    assertNull(phone.saved)
    assertFalse(kept.keeps())
  }

  @Test
  fun removingEveryFingerprintAndFaceForgetsTheAccount() {
    kept.keep(record)
    ready = false
    assertFalse(kept.keeps())
    assertNull(phone.saved)
    ready = true
    assertEquals(KeptOpening.None, open())
    assertTrue(checks.isEmpty())
  }

  @Test
  fun theRecordNamesThePasskeyThatSigns() {
    assertEquals("a1", KeptAccount.credential(record))
    assertNull(KeptAccount.credential("""{"credentialId":""}"""))
    assertNull(KeptAccount.credential("not json"))
  }
}
