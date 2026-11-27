package money.zk.walletengine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The kept account over a phone's Keystore and lock screen. The rules are the same on iOS
 * (`KeptAccountTests.swift`), where iOS itself deletes the item with the passcode.
 */
class KeptAccountTest {
  private val record = """{"version":1,"msk":"0x0a","tag":"ada","credentialId":"a1"}"""

  /** The Keystore and the file it seals, with a record the Keystore can no longer open. */
  private class Phone : KeptAccountVault {
    var saved: ByteArray? = null
    /** The Keystore lost its key, as after the user cleared the phone's credentials. */
    var unreadable = false

    override fun exists() = saved != null
    override fun read() = if (unreadable) null else saved
    override fun write(data: ByteArray) {
      saved = data
    }
    override fun delete() {
      saved = null
    }
  }

  private val phone = Phone()
  private var screenLock = true
  private val kept = KeptAccount(phone) { screenLock }

  @Test
  fun keepsTheAccountUntilForgotten() {
    assertFalse(kept.keeps())
    kept.keep(record)
    assertTrue(kept.keeps())
    assertEquals(record, kept.read())
    kept.forget()
    assertFalse(kept.keeps())
    assertNull(kept.read())
  }

  @Test
  fun aKeepReplacesTheAccountKeptBefore() {
    kept.keep(record)
    kept.keep("""{"credentialId":"b2"}""")
    assertEquals("""{"credentialId":"b2"}""", kept.read())
  }

  @Test
  fun aPhoneWithNoScreenLockKeepsNone() {
    kept.keep(record)
    screenLock = false
    assertThrows(IllegalStateException::class.java) { kept.keep(record) }
    assertNull(phone.saved)
    assertFalse(kept.keeps())
  }

  @Test
  fun removingTheScreenLockForgetsTheAccount() {
    kept.keep(record)
    screenLock = false
    assertFalse(kept.keeps())
    assertNull(phone.saved)
    screenLock = true
    assertNull(kept.read())
  }

  @Test
  fun aReadChecksTheScreenLockToo() {
    kept.keep(record)
    screenLock = false
    assertNull(kept.read())
    assertNull(phone.saved)
  }

  @Test
  fun aRecordTheKeystoreNoLongerOpensIsDeleted() {
    kept.keep(record)
    phone.unreadable = true
    assertNull(kept.read())
    assertNull(phone.saved)
  }

  @Test
  fun theRecordNamesThePasskeyThatSigns() {
    assertEquals("a1", KeptAccount.credential(record))
    assertNull(KeptAccount.credential("""{"credentialId":""}"""))
    assertNull(KeptAccount.credential("not json"))
  }
}
