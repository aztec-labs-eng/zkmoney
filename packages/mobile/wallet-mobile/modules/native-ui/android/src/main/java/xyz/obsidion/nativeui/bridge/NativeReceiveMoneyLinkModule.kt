package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.payments.receivemoneylink.ReceiveMoneyLinkContentView
import xyz.obsidion.nativeui.screens.payments.receivemoneylink.ReceiveMoneyLinkViewModel

/**
 * Kotlin port of ios/Bridge/Payments/ReceiveMoneyLink/
 * {NativeReceiveMoneyLinkModule,NativeReceiveMoneyLinkExpoView}.swift — the
 * requester-side receive-money-via-link bridge. Props / events / payload keys
 * match the iOS definition exactly.
 */
class NativeReceiveMoneyLinkExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ReceiveMoneyLinkViewModel()

  private val onCreateLink by EventDispatcher()
  private val onCopyLink by EventDispatcher()
  private val onShareLink by EventDispatcher()
  private val onBack by EventDispatcher()

  @Composable
  override fun Content() {
    ReceiveMoneyLinkContentView(
      viewModel = viewModel,
      onBack = { onBack(emptyMap()) },
      onCreateLink = { amount, note, days ->
        onCreateLink(
          mapOf(
            "amount" to amount,
            "note" to note,
            "expirationDays" to days,
          ),
        )
      },
      onCopyLink = { onCopyLink(emptyMap()) },
      onShareLink = { onShareLink(emptyMap()) },
    )
  }
}

class NativeReceiveMoneyLinkModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeReceiveMoneyLink")

    View(NativeReceiveMoneyLinkExpoView::class) {
      Events(
        "onCreateLink",
        "onCopyLink",
        "onShareLink",
        "onBack",
      )

      Prop("visible") { view: NativeReceiveMoneyLinkExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("step") { view: NativeReceiveMoneyLinkExpoView, step: String? ->
        view.viewModel.step = step ?: "form"
      }

      Prop("userAddress") { view: NativeReceiveMoneyLinkExpoView, value: String? ->
        view.viewModel.userAddress = value ?: ""
      }

      Prop("linkUrl") { view: NativeReceiveMoneyLinkExpoView, value: String? ->
        view.viewModel.linkUrl = value ?: ""
      }

      Prop("linkDisplay") { view: NativeReceiveMoneyLinkExpoView, value: String? ->
        view.viewModel.linkDisplay = value ?: ""
      }

      Prop("amountLabel") { view: NativeReceiveMoneyLinkExpoView, value: String? ->
        view.viewModel.amountLabel = value ?: ""
      }

      Prop("note") { view: NativeReceiveMoneyLinkExpoView, value: String? ->
        view.viewModel.note = value ?: ""
      }

      Prop("expiryLabel") { view: NativeReceiveMoneyLinkExpoView, value: String? ->
        view.viewModel.expiryLabel = value ?: ""
      }
    }
  }
}
