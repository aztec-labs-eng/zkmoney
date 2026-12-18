package money.zk.walletengine

import android.content.Context

/**
 * A build without the app's aztec-rs PXE, so the page runs its own. native-pxe/build-android.sh
 * builds one in, and src/nativePxe has the host that runs it.
 */
internal object NativePxeHost {
  const val HANDLER = "zkmPxeV6"
  val available: Boolean = false

  suspend fun open(context: Context, storeKey: StoreKey, options: String): Unit = throw absent()

  suspend fun call(method: String, args: String): String = throw absent()

  suspend fun remove(context: Context) {}

  private fun absent() = IllegalStateException("this build has no native PXE")
}
