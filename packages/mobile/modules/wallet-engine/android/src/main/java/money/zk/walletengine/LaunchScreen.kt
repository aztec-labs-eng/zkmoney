package money.zk.walletengine

import android.app.Activity
import android.os.Handler
import android.os.Looper
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import com.facebook.react.bridge.ReactMarker
import com.facebook.react.bridge.ReactMarkerConstants

/**
 * The launch screen, kept until React Native shows the app's first content, so the brand tile goes
 * straight into it. `plugins/withLaunchScreen.js` calls [hold] from `MainActivity`.
 */
object LaunchScreen {
  private val main = Handler(Looper.getMainLooper())
  internal val launches = LaunchHold { ms, run -> main.postDelayed(run, ms) }

  init {
    // React Native marks it on the main thread as it adds a root view's first view, before that frame draws.
    ReactMarker.addListener { name, _, _ ->
      if (name == ReactMarkerConstants.CONTENT_APPEARED) launches.release()
    }
  }

  /**
   * From the activity's `onCreate`, before `super.onCreate`. It also sets the activity's `AppTheme`,
   * in the theme the app's Settings force, if any.
   */
  @JvmStatic
  fun hold(activity: Activity) {
    AppearanceChoice.apply(activity, AppearanceChoice.read(activity))
    activity.installSplashScreen().run {
      setKeepOnScreenCondition { launches.held }
      setOnExitAnimationListener { it.remove() }
    }
    launches.hold()
  }
}
