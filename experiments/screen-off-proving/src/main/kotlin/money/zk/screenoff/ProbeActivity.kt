package money.zk.screenoff

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * A button per mode and one to stop. run.sh starts and stops runs with the `mode` extra instead:
 * a mode's name, or `stop`.
 */
class ProbeActivity : Activity() {
  private lateinit var status: TextView
  private val handler = Handler(Looper.getMainLooper())
  /** The wallet hears the app left from ProcessLifecycleOwner, 700 ms after its activity stops. */
  private val left = Runnable { if (Probe.wantsService) KeepService.start(this) }

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    status = TextView(this)
    val column = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(48, 160, 48, 48)
    }
    for (mode in Probe.MODES) {
      column.addView(Button(this).apply {
        text = mode
        setOnClickListener { begin(mode) }
      })
    }
    column.addView(Button(this).apply {
      text = "stop"
      setOnClickListener { end() }
    })
    column.addView(status)
    setContentView(column)
    follow(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    follow(intent)
  }

  /** As the wallet does, the service runs only while the app is away. */
  override fun onStart() {
    super.onStart()
    Probe.away = false
    handler.removeCallbacks(left)
    KeepService.stop(this)
  }

  override fun onStop() {
    super.onStop()
    Probe.away = true
    handler.postDelayed(left, 700)
  }

  private fun follow(intent: Intent) {
    when (val mode = intent.getStringExtra("mode")) {
      null -> {}
      "stop" -> end()
      else -> begin(mode)
    }
  }

  private fun begin(mode: String) {
    Probe.start(this, mode)
    status.text = "running: $mode"
  }

  private fun end() {
    status.text = Probe.stop(this) ?: "nothing running"
  }
}
