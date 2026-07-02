package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.payments.OnchainTransferSheetViewModel
import xyz.obsidion.nativeui.screens.payments.OnchainTransferSheetWrapperView

/**
 * Kotlin port of ios/Bridge/Payments/OnchainTransferSheet/{NativeOnchainTransferSheetModule,
 * NativeOnchainTransferSheetExpoView}.swift — the Deposit/Withdraw picker sheet.
 * Props / events match the iOS definition exactly.
 */
class NativeOnchainTransferSheetExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = OnchainTransferSheetViewModel()

  private val onDismiss by EventDispatcher()
  private val onDepositTap by EventDispatcher()
  private val onWithdrawTap by EventDispatcher()

  @Composable
  override fun Content() {
    OnchainTransferSheetWrapperView(
      viewModel = viewModel,
      onDismiss = { onDismiss(emptyMap()) },
      onDepositTap = { onDepositTap(emptyMap()) },
      onWithdrawTap = { onWithdrawTap(emptyMap()) },
    )
  }
}

class NativeOnchainTransferSheetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeOnchainTransferSheet")

    View(NativeOnchainTransferSheetExpoView::class) {
      Events("onDismiss", "onDepositTap", "onWithdrawTap")

      Prop("visible") { view: NativeOnchainTransferSheetExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }
    }
  }
}
