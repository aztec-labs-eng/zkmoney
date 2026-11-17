package money.zk.walletengine

import java.io.File
import org.json.JSONException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assume.assumeTrue
import org.junit.Test

class SigningPolicyTest {
  @Test
  fun `the synced page's policy signs its payments and nothing else`() {
    val file = File("src/main/assets/${EnginePage.FOLDER}/signing.json")
    assumeTrue("no synced page: run pnpm engine:sync", file.exists())
    val policy = SigningPolicy.parse(file.readText())
    val cases = listOf("send" to true, "createPaylink" to true, "lookUp" to false, "createPasskey" to false)
    for ((method, signs) in cases) assertEquals(method, signs, policy.signs(method, "{}"))
  }

  @Test
  fun `an action request signs only for the action its entry names`() {
    val policy = SigningPolicy.parse("""{"send":true,"withdrawAction":"confirm"}""")
    val cases = listOf(
      Triple("send", "{}", true),
      Triple("withdrawAction", """{"action":"confirm","amount":"5"}""", true),
      Triple("withdrawAction", """{"action":"cancel"}""", false),
      Triple("withdrawAction", "{}", false),
      Triple("withdrawAction", "not json", false),
      Triple("withdrawAction", """[{"action":"confirm"}]""", false),
      Triple("withdrawAction", """{"action":1}""", false),
      Triple("lookUp", "{}", false),
    )
    for ((method, params, signs) in cases) assertEquals("$method $params", signs, policy.signs(method, params))
  }

  @Test
  fun `a file with an entry that is neither true nor a string holds no policy`() {
    val files = listOf(
      """{"send":false}""",
      """{"send":1}""",
      """["send"]""",
      "not json",
      """{"send":true,"withdrawAction":false}""",
    )
    for (file in files) assertThrows(file, JSONException::class.java) { SigningPolicy.parse(file) }
  }

  @Test
  fun `an empty policy signs nothing`() {
    val policy = SigningPolicy.parse("{}")
    for (method in listOf("send", "createPaylink")) assertEquals(method, false, policy.signs(method, "{}"))
  }
}
