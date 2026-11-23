package money.zk.walletengine

import org.json.JSONException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class SigningPolicyTest {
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
