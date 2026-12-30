package money.zk.passportcheck

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM
import android.view.WindowManager.LayoutParams.FLAG_SECURE

class CheckApplication : Application() {
    override fun attachBaseContext(base: Context) {
        // Before the libraries' own start-up code, which runs between here and onCreate
        if (!BuildConfig.LOUD) Quiet.start()
        super.attachBaseContext(base)
    }

    override fun onCreate() {
        super.onCreate()
        registerActivityLifecycleCallbacks(PrivateScreens)
        Leftovers.delete(this)
        Check.readLastExit(this)
    }
}

/** Every screen of the app, the SDK's included: no picture of it, and nothing typed or filled in. */
private object PrivateScreens : Application.ActivityLifecycleCallbacks {
    override fun onActivityPreCreated(activity: Activity, savedInstanceState: Bundle?) {
        if (BuildConfig.SHOW_SCREENS) return
        activity.window.addFlags(FLAG_SECURE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) activity.setRecentsScreenshotEnabled(false)
    }

    override fun onActivityPostCreated(activity: Activity, savedInstanceState: Bundle?) {
        // A keyboard can remember what is typed, so none opens: a scan that fails is done again
        activity.window.addFlags(FLAG_ALT_FOCUSABLE_IM)
        activity.window.decorView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}

/** The cache holds the prover's setup file and the sanctions list, both public. Anything else in it goes. */
object Leftovers {
    private val publicFile = Regex("srs_g1_\\d+\\.dat|sanctions_[0-9a-f]+\\.json")

    fun delete(context: Context) {
        context.cacheDir.walkBottomUp().filter { it.isFile && !publicFile.matches(it.name) }.forEach { it.delete() }
    }
}
