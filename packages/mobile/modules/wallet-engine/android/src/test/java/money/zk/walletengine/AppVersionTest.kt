package money.zk.walletengine

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The app's version and build number, which Settings shows and the page's error reports carry. The
 * same on iOS (`AppVersionTests.swift`).
 */
class AppVersionTest {
  @Test
  fun `the module gives the version and build alone`() {
    assertEquals(
      mapOf("version" to "1.2.0", "build" to "202611270950"),
      AppVersion("1.2.0", "202611270950").fields,
    )
  }

  @Test
  fun `the page hears them as JSON with the platform`() {
    val json = JSONObject(AppVersion("1.2.0", "202611270950").json())
    assertEquals(3, json.length())
    assertEquals("android", json.getString("platform"))
    assertEquals("1.2.0", json.getString("version"))
    assertEquals("202611270950", json.getString("build"))
  }
}
