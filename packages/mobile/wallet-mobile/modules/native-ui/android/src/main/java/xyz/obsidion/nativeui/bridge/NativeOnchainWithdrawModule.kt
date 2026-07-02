package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import org.json.JSONArray
import xyz.obsidion.nativeui.screens.withdrawals.OnchainWithdrawContentView
import xyz.obsidion.nativeui.screens.withdrawals.OnchainWithdrawRecentWallet
import xyz.obsidion.nativeui.screens.withdrawals.OnchainWithdrawViewModel

/**
 * Kotlin port of ios/Bridge/Withdrawals/{NativeOnchainWithdrawModule,
 * NativeOnchainWithdrawExpoView}.swift — the L2→L1 withdraw recipient picker /
 * address form. Props / events / payload keys match the iOS definition exactly.
 */
class NativeOnchainWithdrawExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = OnchainWithdrawViewModel()

  private val onBack by EventDispatcher()
  private val onSubmit by EventDispatcher()
  private val onConnectWallet by EventDispatcher()

  @Composable
  override fun Content() {
    OnchainWithdrawContentView(
      viewModel = viewModel,
      onBack = { onBack(emptyMap()) },
      onSubmit = { address, alias, provenance ->
        onSubmit(
          mapOf(
            "address" to address,
            "alias" to alias,
            "provenance" to provenance,
          ),
        )
      },
      onConnectWallet = { onConnectWallet(emptyMap()) },
    )
  }
}

class NativeOnchainWithdrawModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeOnchainWithdraw")

    View(NativeOnchainWithdrawExpoView::class) {
      Events("onBack", "onSubmit", "onConnectWallet")

      Prop("visible") { view: NativeOnchainWithdrawExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("startMode") { view: NativeOnchainWithdrawExpoView, value: String? ->
        view.viewModel.startMode = value ?: "recent"
      }

      Prop("recentWallets") { view: NativeOnchainWithdrawExpoView, json: String? ->
        view.viewModel.recentWallets = parseRecentWallets(json)
      }

      Prop("balance") { view: NativeOnchainWithdrawExpoView, value: String? ->
        view.viewModel.balanceDisplay = value ?: ""
      }

      Prop("balanceRaw") { view: NativeOnchainWithdrawExpoView, value: Double? ->
        view.viewModel.balanceRaw = value ?: 0.0
      }

      Prop("tokenSymbol") { view: NativeOnchainWithdrawExpoView, value: String? ->
        view.viewModel.tokenSymbol = value ?: "USDC"
      }

      Prop("etaText") { view: NativeOnchainWithdrawExpoView, value: String? ->
        view.viewModel.etaText = value ?: "~15 minutes"
      }

      Prop("prefillAddress") { view: NativeOnchainWithdrawExpoView, value: String? ->
        view.viewModel.prefillAddress = value ?: ""
      }

      Prop("prefillAlias") { view: NativeOnchainWithdrawExpoView, value: String? ->
        view.viewModel.prefillAlias = value ?: ""
      }

      Prop("prefillProvenance") { view: NativeOnchainWithdrawExpoView, value: String? ->
        view.viewModel.prefillProvenance = value ?: "deposit-attested"
      }
    }
  }
}

/** Parses the JSON array of `{id, address, alias?, imageUrl?, provenance?}`. */
private fun parseRecentWallets(json: String?): List<OnchainWithdrawRecentWallet> {
  if (json.isNullOrEmpty()) return emptyList()
  return try {
    val arr = JSONArray(json)
    buildList {
      for (i in 0 until arr.length()) {
        val dict = arr.optJSONObject(i) ?: continue
        val id = dict.optString("id", "")
        val address = dict.optString("address", "")
        if (id.isEmpty() && address.isEmpty()) continue
        add(
          OnchainWithdrawRecentWallet(
            id = id,
            address = address,
            alias = dict.optString("alias", ""),
            imageUrl = if (dict.isNull("imageUrl")) null else dict.optString("imageUrl"),
            provenance = dict.optString("provenance", "").ifEmpty { "deposit-attested" },
          ),
        )
      }
    }
  } catch (_: Exception) {
    emptyList()
  }
}
