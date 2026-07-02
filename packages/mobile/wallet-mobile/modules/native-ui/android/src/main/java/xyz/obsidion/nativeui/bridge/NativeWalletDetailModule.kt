package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.wallets.walletdetail.WalletDetailContentView
import xyz.obsidion.nativeui.screens.wallets.walletdetail.WalletDetailViewModel

/**
 * Android port of ios/Bridge/Wallets/WalletDetail/NativeWalletDetailModule.swift +
 * NativeWalletDetailExpoView.swift. Same Name, Events (onAddFundsTap and
 * onAmountChipTap carry `{ amount }`) and Props.
 */
class NativeWalletDetailExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = WalletDetailViewModel()

  private val onAddFundsTap by EventDispatcher()
  private val onAmountChipTap by EventDispatcher()
  private val onBack by EventDispatcher()

  @Composable
  override fun Content() {
    WalletDetailContentView(
      viewModel = viewModel,
      onAddFundsTap = { amount -> onAddFundsTap(mapOf("amount" to amount)) },
      onAmountChipTap = { amount -> onAmountChipTap(mapOf("amount" to amount)) },
      onBack = { onBack(emptyMap()) },
    )
  }
}

class NativeWalletDetailModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeWalletDetail")

    View(NativeWalletDetailExpoView::class) {
      Events(
        "onAddFundsTap",
        "onAmountChipTap",
        "onBack",
      )

      Prop("visible") { view: NativeWalletDetailExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("walletName") { view: NativeWalletDetailExpoView, name: String? ->
        view.viewModel.walletName = name ?: ""
      }

      Prop("walletAddress") { view: NativeWalletDetailExpoView, address: String? ->
        view.viewModel.walletAddress = address ?: ""
      }

      Prop("walletImageUrl") { view: NativeWalletDetailExpoView, url: String? ->
        view.viewModel.walletImageUrl = url
      }

      Prop("recipientName") { view: NativeWalletDetailExpoView, name: String? ->
        view.viewModel.recipientName = name ?: "You"
      }

      Prop("recipientHandle") { view: NativeWalletDetailExpoView, handle: String? ->
        view.viewModel.recipientHandle = handle ?: ""
      }

      Prop("balance") { view: NativeWalletDetailExpoView, balance: String? ->
        view.viewModel.balance = balance ?: ""
      }

      Prop("balanceLoading") { view: NativeWalletDetailExpoView, loading: Boolean? ->
        view.viewModel.balanceLoading = loading ?: false
      }

      Prop("currency") { view: NativeWalletDetailExpoView, currency: String? ->
        view.viewModel.currency = currency ?: "USDC"
      }

      Prop("txStatus") { view: NativeWalletDetailExpoView, status: String? ->
        view.viewModel.txStatus = status ?: "idle"
      }
    }
  }
}
