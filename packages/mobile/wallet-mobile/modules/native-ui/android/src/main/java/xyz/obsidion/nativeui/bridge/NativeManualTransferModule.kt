package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.deposits.manualtransfer.ManualTransferContentView
import xyz.obsidion.nativeui.screens.deposits.manualtransfer.ManualTransferViewModel

/**
 * Android port of ios/Bridge/Deposits/ManualTransfer/NativeManualTransferModule.swift +
 * NativeManualTransferExpoView.swift. Same Name, Events and Props.
 */
class NativeManualTransferExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ManualTransferViewModel()

  private val onCopyTap by EventDispatcher()
  private val onShareTap by EventDispatcher()
  private val onRefreshTap by EventDispatcher()
  private val onBack by EventDispatcher()

  @Composable
  override fun Content() {
    ManualTransferContentView(
      viewModel = viewModel,
      onCopyTap = { onCopyTap(emptyMap()) },
      onShareTap = { onShareTap(emptyMap()) },
      onRefreshTap = { onRefreshTap(emptyMap()) },
      onBack = { onBack(emptyMap()) },
    )
  }
}

class NativeManualTransferModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeManualTransfer")

    View(NativeManualTransferExpoView::class) {
      Events(
        "onCopyTap",
        "onShareTap",
        "onRefreshTap",
        "onBack",
      )

      Prop("visible") { view: NativeManualTransferExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("depositAddress") { view: NativeManualTransferExpoView, address: String? ->
        view.viewModel.depositAddress = address ?: ""
      }

      Prop("tokenSymbol") { view: NativeManualTransferExpoView, symbol: String? ->
        view.viewModel.tokenSymbol = symbol ?: "USDC"
      }

      Prop("networkName") { view: NativeManualTransferExpoView, name: String? ->
        view.viewModel.networkName = name ?: "Ethereum (ERC20)"
      }

      Prop("tokenLogoUrl") { view: NativeManualTransferExpoView, url: String? ->
        view.viewModel.tokenLogoUrl = url
      }

      Prop("isGenerating") { view: NativeManualTransferExpoView, generating: Boolean? ->
        view.viewModel.isGenerating = generating ?: false
      }

      Prop("qrPayload") { view: NativeManualTransferExpoView, payload: String? ->
        view.viewModel.qrPayload = payload ?: ""
      }
    }
  }
}
