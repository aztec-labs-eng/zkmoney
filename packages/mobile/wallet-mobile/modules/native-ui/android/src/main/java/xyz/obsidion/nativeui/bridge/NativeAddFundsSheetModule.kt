package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.deposits.addfundssheet.AddFundsSheetViewModel
import xyz.obsidion.nativeui.screens.deposits.addfundssheet.AddFundsSheetWrapperView

/**
 * Android port of ios/Bridge/Deposits/AddFundsSheet/NativeAddFundsSheetModule.swift +
 * NativeAddFundsSheetExpoView.swift. Same Name, Events and Props.
 */
class NativeAddFundsSheetExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = AddFundsSheetViewModel()

  private val onDismiss by EventDispatcher()
  private val onSelectZkUser by EventDispatcher()
  private val onConnectWalletTap by EventDispatcher()
  private val onSelectPaymentLink by EventDispatcher()

  @Composable
  override fun Content() {
    AddFundsSheetWrapperView(
      viewModel = viewModel,
      onDismiss = { onDismiss(emptyMap()) },
      onSelectZkUser = { onSelectZkUser(emptyMap()) },
      onConnectWalletTap = { onConnectWalletTap(emptyMap()) },
      onSelectPaymentLink = { onSelectPaymentLink(emptyMap()) },
    )
  }
}

class NativeAddFundsSheetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeAddFundsSheet")

    View(NativeAddFundsSheetExpoView::class) {
      Events("onDismiss", "onSelectZkUser", "onConnectWalletTap", "onSelectPaymentLink")

      Prop("visible") { view: NativeAddFundsSheetExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }
    }
  }
}
