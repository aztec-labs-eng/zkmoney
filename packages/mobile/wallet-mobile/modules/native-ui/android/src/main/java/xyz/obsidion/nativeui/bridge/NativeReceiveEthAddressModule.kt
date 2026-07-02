package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.payments.receivefrometh.ReceiveEthAddressContentView
import xyz.obsidion.nativeui.screens.payments.receivefrometh.ReceiveEthAddressViewModel

/**
 * Android port of ios/Bridge/Payments/ReceiveFromEth/NativeReceiveEthAddressModule.swift +
 * NativeReceiveEthAddressExpoView.swift. Same Name, Events and Props.
 */
class NativeReceiveEthAddressExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ReceiveEthAddressViewModel()

  private val onCopyTap by EventDispatcher()
  private val onShareTap by EventDispatcher()
  private val onConnectWalletTap by EventDispatcher()
  private val onHelpTap by EventDispatcher()
  private val onBack by EventDispatcher()

  @Composable
  override fun Content() {
    ReceiveEthAddressContentView(
      viewModel = viewModel,
      onCopyTap = { onCopyTap(emptyMap()) },
      onShareTap = { onShareTap(emptyMap()) },
      onConnectWalletTap = { onConnectWalletTap(emptyMap()) },
      onHelpTap = { onHelpTap(emptyMap()) },
      onBack = { onBack(emptyMap()) },
    )
  }
}

class NativeReceiveEthAddressModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeReceiveEthAddress")

    View(NativeReceiveEthAddressExpoView::class) {
      Events(
        "onCopyTap",
        "onShareTap",
        "onConnectWalletTap",
        "onHelpTap",
        "onBack",
      )

      Prop("visible") { view: NativeReceiveEthAddressExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("depositAddress") { view: NativeReceiveEthAddressExpoView, address: String? ->
        view.viewModel.depositAddress = address ?: ""
      }

      Prop("tokenSymbol") { view: NativeReceiveEthAddressExpoView, symbol: String? ->
        view.viewModel.tokenSymbol = symbol ?: "USDC"
      }

      Prop("networkName") { view: NativeReceiveEthAddressExpoView, name: String? ->
        view.viewModel.networkName = name ?: "Ethereum (ERC20)"
      }

      Prop("isGenerating") { view: NativeReceiveEthAddressExpoView, generating: Boolean? ->
        view.viewModel.isGenerating = generating ?: false
      }
    }
  }
}
