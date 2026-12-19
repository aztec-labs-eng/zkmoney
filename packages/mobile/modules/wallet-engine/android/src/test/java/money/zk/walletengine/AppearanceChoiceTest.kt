package money.zk.walletengine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The look the app's Settings picked, as the phone keeps it (internal-docs/mobile/README.md, "Settings"). The
 * rules are the same on iOS (`AppearanceChoiceTests.swift`).
 */
class AppearanceChoiceTest {
  @Test
  fun `a launch takes the theme the choice forces`() {
    assertEquals(AppearanceChoice.Theme.LIGHT, AppearanceChoice.theme("""{"theme":"light","background":"film"}"""))
    assertEquals(AppearanceChoice.Theme.DARK, AppearanceChoice.theme("""{"theme":"dark","background":"flat"}"""))
  }

  @Test
  fun `a launch follows the phone otherwise`() {
    for (json in listOf(
      null, "", "not json", "[]", "{}", """{"theme":"system"}""", """{"theme":"sepia"}""", """{"theme":1}""",
    )) {
      assertNull(json, AppearanceChoice.theme(json))
    }
  }
}
