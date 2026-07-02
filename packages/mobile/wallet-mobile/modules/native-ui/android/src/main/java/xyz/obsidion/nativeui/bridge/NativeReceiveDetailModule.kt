package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.payments.receivefrometh.ReceiveDetailContentView
import xyz.obsidion.nativeui.screens.payments.receivefrometh.ReceiveDetailViewModel

/**
 * Android port of ios/Bridge/Payments/ReceiveFromEth/NativeReceiveDetailModule.swift +
 * NativeReceiveDetailExpoView.swift. Same Name, Events and Props.
 */
class NativeReceiveDetailExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ReceiveDetailViewModel()

  private val onClose by EventDispatcher()

  @Composable
  override fun Content() {
    ReceiveDetailContentView(
      viewModel = viewModel,
      onClose = { onClose(emptyMap()) },
    )
  }
}

class NativeReceiveDetailModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeReceiveDetail")

    View(NativeReceiveDetailExpoView::class) {
      Events("onClose")

      Prop("visible") { view: NativeReceiveDetailExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("status") { view: NativeReceiveDetailExpoView, status: String? ->
        view.viewModel.status = status ?: "pending"
      }

      Prop("amount") { view: NativeReceiveDetailExpoView, amount: String? ->
        view.viewModel.amount = amount ?: ""
      }

      Prop("fromAddress") { view: NativeReceiveDetailExpoView, address: String? ->
        view.viewModel.fromAddress = address ?: ""
      }

      Prop("dateText") { view: NativeReceiveDetailExpoView, date: String? ->
        view.viewModel.dateText = date ?: ""
      }

      Prop("estimatedTime") { view: NativeReceiveDetailExpoView, time: String? ->
        view.viewModel.estimatedTime = time ?: "~15 minutes"
      }

      Prop("statusRemaining") { view: NativeReceiveDetailExpoView, remaining: String? ->
        view.viewModel.statusRemaining = remaining ?: ""
      }

      Prop("currency") { view: NativeReceiveDetailExpoView, currency: String? ->
        view.viewModel.currency = currency ?: "USDC"
      }

      Prop("networkName") { view: NativeReceiveDetailExpoView, name: String? ->
        view.viewModel.networkName = name ?: "Ethereum (ERC20)"
      }
    }
  }
}
