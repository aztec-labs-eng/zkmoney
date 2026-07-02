package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import org.json.JSONObject
import xyz.obsidion.nativeui.models.ContactPayloadDTO
import xyz.obsidion.nativeui.models.colorFromHex
import xyz.obsidion.nativeui.screens.payments.contactamountflow.ContactAmountFlowContentView
import xyz.obsidion.nativeui.screens.payments.contactamountflow.ContactAmountFlowViewModel
import xyz.obsidion.nativeui.screens.payments.contactamountflow.ParkedSendButtonState

/**
 * Kotlin port of ios/Bridge/Payments/ContactAmountFlow/{NativeContactAmountFlowModule,
 * NativeContactAmountFlowExpoView}.swift — the Send/Request amount flow bridge.
 * Props / events / payload keys match the iOS definition exactly.
 */
class NativeContactAmountFlowExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ContactAmountFlowViewModel()

  private val onBack by EventDispatcher()
  private val onAmountEntered by EventDispatcher()
  private val onConfirmTap by EventDispatcher()
  private val onCancelConfirm by EventDispatcher()
  private val onDone by EventDispatcher()
  private val onRetry by EventDispatcher()
  private val onRequestLocalCancel by EventDispatcher()
  private val onViewActivity by EventDispatcher()
  private val onRetryCancel by EventDispatcher()

  @Composable
  override fun Content() {
    ContactAmountFlowContentView(
      viewModel = viewModel,
      onBack = { onBack(emptyMap()) },
      // iOS sends `["amount": String(amount)]` — a stringified double.
      onAmountEntered = { amount -> onAmountEntered(mapOf("amount" to amount.toString())) },
      onConfirmTap = { onConfirmTap(emptyMap()) },
      onCancelConfirm = { onCancelConfirm(emptyMap()) },
      onDone = { onDone(emptyMap()) },
      onRetry = { onRetry(emptyMap()) },
      onRequestLocalCancel = { onRequestLocalCancel(emptyMap()) },
      onViewActivity = { onViewActivity(emptyMap()) },
      onRetryCancel = { onRetryCancel(emptyMap()) },
    )
  }
}

/**
 * Wire shape for the `parkedSendButtonState` prop — matches the hook's
 * `parkedSendButtonState` shape exactly. Optional; when null the view falls
 * back to the standard "Send" / "Request" CTA.
 */
class ParkedSendButtonStateDTO : Record {
  @Field var label: String = "Send"
  @Field var disabled: Boolean = false
  @Field var spinner: Boolean = false
  @Field var failedReason: String? = null

  val resolved: ParkedSendButtonState
    get() = ParkedSendButtonState(
      label = label,
      disabled = disabled,
      spinner = spinner,
      failedReason = failedReason,
    )
}

class NativeContactAmountFlowModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeContactAmountFlow")

    View(NativeContactAmountFlowExpoView::class) {
      Events(
        "onBack",
        "onAmountEntered",
        "onConfirmTap",
        "onCancelConfirm",
        "onDone",
        "onRetry",
        "onRequestLocalCancel",
        "onViewActivity",
        "onRetryCancel",
      )

      Prop("visible") { view: NativeContactAmountFlowExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("mode") { view: NativeContactAmountFlowExpoView, mode: String? ->
        view.viewModel.modeKey = mode ?: "send"
      }

      Prop("step") { view: NativeContactAmountFlowExpoView, step: String? ->
        view.viewModel.step = step ?: "amount"
      }

      Prop("contact") { view: NativeContactAmountFlowExpoView, json: String? ->
        if (json == null) return@Prop
        val contact = runCatching {
          ContactPayloadDTO.fromJson(JSONObject(json)).resolved
        }.getOrNull() ?: return@Prop
        view.viewModel.contact = contact
      }

      Prop("currentUserName") { view: NativeContactAmountFlowExpoView, name: String? ->
        view.viewModel.currentUserName = name ?: "You"
      }

      Prop("currentUserHandle") { view: NativeContactAmountFlowExpoView, handle: String? ->
        view.viewModel.currentUserHandle = handle ?: ""
      }

      Prop("currentUserAvatarColorHex") { view: NativeContactAmountFlowExpoView, hex: List<String>? ->
        view.viewModel.currentUserAvatarColors =
          (hex ?: listOf("#A000FF", "#0099FF")).map { colorFromHex(it) }
      }

      Prop("balance") { view: NativeContactAmountFlowExpoView, balance: Double? ->
        view.viewModel.balance = balance ?: 0.0
      }

      Prop("errorMessage") { view: NativeContactAmountFlowExpoView, message: String? ->
        view.viewModel.errorMessage = message ?: ""
      }

      Prop("provingStage") { view: NativeContactAmountFlowExpoView, stage: String? ->
        view.viewModel.provingStage = stage ?: ""
      }

      Prop("provingElapsed") { view: NativeContactAmountFlowExpoView, elapsed: Int? ->
        view.viewModel.provingElapsed = elapsed ?: 0
      }

      // True while the native passkey modal is up — freezes the send Sending
      // Cancel countdown (see ContactConfirmationSheet).
      Prop("signing") { view: NativeContactAmountFlowExpoView, signing: Boolean? ->
        view.viewModel.signing = signing ?: false
      }

      Prop("cancelCountdown") { view: NativeContactAmountFlowExpoView, seconds: Int? ->
        view.viewModel.cancelCountdown = seconds ?: 0
      }

      Prop("successTitle") { view: NativeContactAmountFlowExpoView, title: String? ->
        view.viewModel.successTitle = title ?: "Funds sent!"
      }

      Prop("successSubtitle") { view: NativeContactAmountFlowExpoView, subtitle: String? ->
        view.viewModel.successSubtitle =
          subtitle ?: "Transaction complete, the funds should arrive in seconds"
      }

      // failure-mode discriminator for the in-modal Failed SheetState. Drives
      // the primary-action CTA copy + behavior.
      Prop("failureKind") { view: NativeContactAmountFlowExpoView, kind: String? ->
        view.viewModel.failureKind = kind ?: "generic"
      }

      // parked-prove Send button state — { label, disabled, spinner, failedReason? }.
      Prop("parkedSendButtonState") { view: NativeContactAmountFlowExpoView, state: ParkedSendButtonStateDTO? ->
        view.viewModel.parkedSendButtonState = state?.resolved
      }
    }
  }
}
