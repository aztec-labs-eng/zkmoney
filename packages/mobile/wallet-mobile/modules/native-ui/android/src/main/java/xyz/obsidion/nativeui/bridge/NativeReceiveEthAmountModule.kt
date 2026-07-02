package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.payments.receivefrometh.ReceiveEthAmountContentView
import xyz.obsidion.nativeui.screens.payments.receivefrometh.ReceiveEthAmountViewModel

/**
 * Android port of ios/Bridge/Payments/ReceiveFromEth/NativeReceiveEthAmountModule.swift +
 * NativeReceiveEthAmountExpoView.swift. Same Name, Events (onSendMoney carries
 * `{ amount }`) and Props.
 */
class NativeReceiveEthAmountExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ReceiveEthAmountViewModel()

  private val onSendMoney by EventDispatcher()
  private val onBack by EventDispatcher()

  @Composable
  override fun Content() {
    ReceiveEthAmountContentView(
      viewModel = viewModel,
      onSendMoney = { amount -> onSendMoney(mapOf("amount" to amount)) },
      onBack = { onBack(emptyMap()) },
    )
  }
}

class NativeReceiveEthAmountModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeReceiveEthAmount")

    View(NativeReceiveEthAmountExpoView::class) {
      Events(
        "onSendMoney",
        "onBack",
      )

      Prop("visible") { view: NativeReceiveEthAmountExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("walletName") { view: NativeReceiveEthAmountExpoView, name: String? ->
        view.viewModel.walletName = name ?: ""
      }

      Prop("walletAddress") { view: NativeReceiveEthAmountExpoView, address: String? ->
        view.viewModel.walletAddress = address ?: ""
      }

      Prop("balance") { view: NativeReceiveEthAmountExpoView, balance: String? ->
        view.viewModel.balance = balance ?: ""
      }

      Prop("currency") { view: NativeReceiveEthAmountExpoView, currency: String? ->
        view.viewModel.currency = currency ?: "USDC"
      }

      Prop("networkName") { view: NativeReceiveEthAmountExpoView, name: String? ->
        view.viewModel.networkName = name ?: "Ethereum (ERC20)"
      }

      Prop("txStatus") { view: NativeReceiveEthAmountExpoView, status: String? ->
        view.viewModel.txStatus = status ?: "idle"
      }
    }
  }
}
