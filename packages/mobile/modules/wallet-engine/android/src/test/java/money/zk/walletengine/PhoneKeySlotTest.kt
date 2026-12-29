package money.zk.walletengine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Each account's phone key in a slot of its own, as `PhoneKey` names its file. The same on iOS
 * (`PhoneKeySlotTests.swift`).
 */
class PhoneKeySlotTest {
  private val first = "0123456789abcdef0123456789abcdef"
  private val second = "fedcba9876543210fedcba9876543210"

  @Test
  fun twoSlotsKeepTheirKeysInDifferentFiles() {
    val a = PhoneKeySlot.of(first)!!
    val b = PhoneKeySlot.of(second)!!
    assertEquals("phone-key.$first", a.file)
    assertNotEquals(a.file, b.file)
  }

  @Test
  fun theEmptySlotIsTheKeyFromBeforeSlots() {
    assertEquals("phone-key", PhoneKeySlot.of("")!!.file)
  }

  @Test
  fun refusesAnyOtherName() {
    listOf(
      "0123456789ABCDEF0123456789ABCDEF", "0123456789abcdef", first + "0", "../phone-key",
      "0123456789abcdef0123456789abcdeg",
    ).forEach { assertNull(it, PhoneKeySlot.of(it)) }
  }

  @Test
  fun readsTheSlotsBackFromTheirFiles() {
    val files = listOf(
      "phone-key", "phone-key.$first", "phone-key.$second", "phone-key.new", "phone-key.$first.new",
      "store-key", "phone-keys", "phone-key.",
    )
    assertEquals(listOf("", first, second), PhoneKeySlot.kept(files).map { it.name })
  }
}
