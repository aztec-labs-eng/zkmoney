package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.payments.sendfundslink.PaylinkSuccessDetail
import xyz.obsidion.nativeui.screens.payments.sendfundslink.SendFundsLinkContentView
import xyz.obsidion.nativeui.screens.payments.sendfundslink.SendFundsLinkViewModel

/**
 * Kotlin port of ios/Bridge/Payments/SendFundsLink/
 * {NativeSendFundsLinkModule,NativeSendFundsLinkExpoView}.swift — the
 * send-money-via-link escrow paylink bridge. Props / events / payload keys
 * match the iOS definition exactly.
 */
class NativeSendFundsLinkExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = SendFundsLinkViewModel()

  private val onBack by EventDispatcher()
  private val onSendTap by EventDispatcher()
  private val onCopyLink by EventDispatcher()
  private val onShareLink by EventDispatcher()
  private val onCancelPaylink by EventDispatcher()
  private val onRefundCancel by EventDispatcher()
  private val onConfirmRefund by EventDispatcher()
  private val onDone by EventDispatcher()

  @Composable
  override fun Content() {
    SendFundsLinkContentView(
      viewModel = viewModel,
      onBack = { onBack(emptyMap()) },
      onSendTap = { amount, note, expirationDays, protectionEnabled, validationType, validationValue ->
        onSendTap(
          mapOf(
            "amount" to amount,
            "note" to note,
            "expirationDays" to expirationDays,
            "protectionEnabled" to protectionEnabled,
            "validationType" to validationType,
            "validationValue" to validationValue,
          ),
        )
      },
      onCopyLink = { onCopyLink(emptyMap()) },
      onShareLink = { onShareLink(emptyMap()) },
      onCancelPaylink = { onCancelPaylink(emptyMap()) },
      onRefundCancel = { onRefundCancel(emptyMap()) },
      onConfirmRefund = { onConfirmRefund(emptyMap()) },
      onDone = { onDone(emptyMap()) },
    )
  }

  companion object {
    /**
     * Maps the JS-side `successDetail` dictionary to a Kotlin data class.
     * Returns `null` only when the dictionary itself is null; missing fields
     * default to empty strings so the UI never crashes on an incomplete
     * payload.
     */
    fun parseSuccessDetail(dict: Map<String, Any?>?): PaylinkSuccessDetail? {
      if (dict == null) return null
      fun str(key: String) = dict[key] as? String ?: ""
      return PaylinkSuccessDetail(
        claimURL = str("claimURL"),
        claimURLSuffix = str("claimURLSuffix"),
        claimMethod = str("claimMethod"),
        claimableBy = str("claimableBy"),
        amountFormatted = str("amountFormatted"),
        note = str("note"),
        counterparty = str("counterparty"),
        createdOn = str("createdOn"),
        expiryDuration = str("expiryDuration"),
        expirationStatus = str("expirationStatus"),
      )
    }
  }
}

class NativeSendFundsLinkModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeSendFundsLink")

    View(NativeSendFundsLinkExpoView::class) {
      Events(
        "onBack",
        "onSendTap",
        "onCopyLink",
        "onShareLink",
        "onCancelPaylink",
        "onRefundCancel",
        "onConfirmRefund",
        "onDone",
      )

      Prop("visible") { view: NativeSendFundsLinkExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("step") { view: NativeSendFundsLinkExpoView, step: String? ->
        view.viewModel.step = step ?: "amount"
      }

      Prop("amount") { view: NativeSendFundsLinkExpoView, amount: String? ->
        view.viewModel.amount = amount ?: ""
      }

      Prop("provingStage") { view: NativeSendFundsLinkExpoView, stage: String? ->
        view.viewModel.provingStage = stage ?: ""
      }

      Prop("provingElapsed") { view: NativeSendFundsLinkExpoView, elapsed: Int? ->
        view.viewModel.provingElapsed = elapsed ?: 0
      }

      Prop("signing") { view: NativeSendFundsLinkExpoView, signing: Boolean? ->
        view.viewModel.signing = signing ?: false
      }

      Prop("paylinkUrl") { view: NativeSendFundsLinkExpoView, url: String? ->
        view.viewModel.paylinkUrl = url ?: ""
      }

      Prop("createdTimestamp") { view: NativeSendFundsLinkExpoView, timestamp: String? ->
        view.viewModel.createdTimestamp = timestamp ?: ""
      }

      Prop("errorMessage") { view: NativeSendFundsLinkExpoView, errorMessage: String? ->
        view.viewModel.errorMessage = errorMessage ?: ""
      }

      Prop("senderName") { view: NativeSendFundsLinkExpoView, senderName: String? ->
        view.viewModel.senderName = senderName ?: ""
      }

      Prop("senderHandle") { view: NativeSendFundsLinkExpoView, senderHandle: String? ->
        view.viewModel.senderHandle = senderHandle ?: ""
      }

      Prop("balance") { view: NativeSendFundsLinkExpoView, balance: Double? ->
        view.viewModel.balance = balance ?: 0.0
      }

      Prop("userAddress") { view: NativeSendFundsLinkExpoView, userAddress: String? ->
        view.viewModel.userAddress = userAddress ?: ""
      }

      Prop("successDetail") { view: NativeSendFundsLinkExpoView, detail: Map<String, Any?>? ->
        view.viewModel.successDetail = NativeSendFundsLinkExpoView.parseSuccessDetail(detail)
      }

      Prop("showTestExpiryOption") { view: NativeSendFundsLinkExpoView, show: Boolean? ->
        view.viewModel.showTestExpiryOption = show ?: false
      }
    }
  }
}
