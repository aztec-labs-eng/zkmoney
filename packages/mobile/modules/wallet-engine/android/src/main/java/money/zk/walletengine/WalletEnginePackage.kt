package money.zk.walletengine

import android.content.Context
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

/** What the module adds to the app's activity: Expo finds it by its name, `*Package`. */
class WalletEnginePackage : Package {
  override fun createReactActivityLifecycleListeners(
    activityContext: Context,
  ): List<ReactActivityLifecycleListener> = listOf(AppLinkListener())
}
