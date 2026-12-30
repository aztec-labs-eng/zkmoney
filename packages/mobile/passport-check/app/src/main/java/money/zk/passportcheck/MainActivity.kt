package money.zk.passportcheck

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(SystemBarStyle.dark(0), SystemBarStyle.dark(0))
        super.onCreate(savedInstanceState)
        setContent { MaterialTheme(darkColorScheme(primary = Color(0xFFFF922B), onPrimary = Color.Black)) { CheckScreen() } }
    }
}

@Composable
private fun CheckScreen() {
    val activity = LocalActivity.current ?: return
    Column(
        Modifier.fillMaxSize().background(Color(0xFF16130F)).safeDrawingPadding().verticalScroll(rememberScrollState())
            .padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text("Passport test", color = Color.White, fontSize = 30.sp, fontWeight = FontWeight.Bold)
        Words("This is not the zk.money app. It checks one passport with ZKPassport on this phone, and keeps nothing from it.")
        Button(enabled = !Check.isRunning, onClick = { Check.run(activity) }, modifier = Modifier.fillMaxWidth().height(56.dp)) {
            Text("Scan", fontSize = 18.sp)
        }
        Rehearsal(activity)
        Check.lastExit?.let { Words(it, Color(0xFFFFA8A8)) }
        Check.report?.let { report ->
            Text(
                report.headline, color = Color(if (report.passed) 0xFF8CE99A else 0xFFFFA8A8), fontSize = 22.sp,
                fontWeight = FontWeight.SemiBold,
            )
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                for ((label, value) in report.lines) {
                    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(16.dp)) {
                        Text(label, color = Color(0xFFCED4DA), fontSize = 15.sp, modifier = Modifier.weight(1f))
                        Text(value, color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
        Words("Version ${BuildConfig.VERSION_NAME}")
    }
}

@Composable
fun Words(text: String, color: Color = Color(0xFFADB5BD)) = Text(text, color = color, fontSize = 14.sp, lineHeight = 20.sp)
