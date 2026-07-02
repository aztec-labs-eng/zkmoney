package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaymentLinkSheet
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaymentLinkSheetViewModel

/**
 * Kotlin port of ios/Bridge/Payments/PaymentLinkIntroSheet/
 * {NativePaymentLinkIntroSheetModule,NativePaymentLinkIntroSheetExpoView}.swift —
 * the "Payment link" send/request picker sheet shown from the NewPayment
 * page. Props / events match the iOS definition exactly.
 */
class NativePaymentLinkIntroSheetExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = PaymentLinkSheetViewModel()

  private val onDismiss by EventDispatcher()
  private val onSendPayment by EventDispatcher()

  @Composable
  override fun Content() {
    PaymentLinkSheet(
      viewModel = viewModel,
      onDismiss = { onDismiss(emptyMap()) },
      onSendPayment = { onSendPayment(emptyMap()) },
    )
  }
}

class NativePaymentLinkIntroSheetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativePaymentLinkIntroSheet")

    View(NativePaymentLinkIntroSheetExpoView::class) {
      Events("onDismiss", "onSendPayment")

      Prop("visible") { view: NativePaymentLinkIntroSheetExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }
    }
  }
}
