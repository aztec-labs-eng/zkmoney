package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.withdrawals.WithdrawFundsContentView
import xyz.obsidion.nativeui.screens.withdrawals.WithdrawFundsViewModel

/**
 * Kotlin port of ios/Bridge/Withdrawals/{NativeWithdrawFundsModule,
 * NativeWithdrawFundsExpoView}.swift — the L2→L1 withdraw amount / confirm /
 * sending / detail / failed step machine. Props / events / payload keys match
 * the iOS definition exactly.
 */
class NativeWithdrawFundsExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = WithdrawFundsViewModel()

  private val onBack by EventDispatcher()
  private val onAmountEntered by EventDispatcher()
  private val onConfirmTap by EventDispatcher()
  private val onDone by EventDispatcher()
  private val onRetry by EventDispatcher()

  // Smoke-feedback round-1: dedicated Cancel-during-proving event. Distinct
  // from `onBack` (which dismisses the modal entirely); `onRequestLocalCancel`
  // fires React's `withdrawFlow.cancel()` and leaves the modal mounted to
  // render the cleaning-up indicator.
  private val onRequestLocalCancel by EventDispatcher()

  @Composable
  override fun Content() {
    WithdrawFundsContentView(
      viewModel = viewModel,
      onBack = { onBack(emptyMap()) },
      onAmountEntered = { amount -> onAmountEntered(mapOf("amount" to amount)) },
      onConfirmTap = { onConfirmTap(emptyMap()) },
      onDone = { onDone(emptyMap()) },
      onRetry = { onRetry(emptyMap()) },
      onRequestLocalCancel = { onRequestLocalCancel(emptyMap()) },
    )
  }
}

class NativeWithdrawFundsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeWithdrawFunds")

    View(NativeWithdrawFundsExpoView::class) {
      Events(
        "onBack",
        "onAmountEntered",
        "onConfirmTap",
        "onDone",
        "onRetry",
        "onRequestLocalCancel",
      )

      Prop("visible") { view: NativeWithdrawFundsExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("recipientAddress") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.recipientAddress = value ?: ""
      }

      Prop("recipientAlias") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.recipientAlias = value ?: ""
      }

      Prop("recipientProvenance") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.recipientProvenance = value ?: "saved-recipient"
      }

      Prop("step") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.step = value ?: "amount"
      }

      Prop("amount") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.amount = value ?: ""
      }

      Prop("balance") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.balanceDisplay = value ?: ""
      }

      Prop("balanceRaw") { view: NativeWithdrawFundsExpoView, value: Double? ->
        view.viewModel.balanceRaw = value ?: 0.0
      }

      Prop("tokenSymbol") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.tokenSymbol = value ?: "USDC"
      }

      Prop("etaText") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.etaText = value ?: ""
      }

      Prop("errorMessage") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.errorMessage = value ?: ""
      }

      Prop("l1TxHash") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.l1TxHash = value ?: ""
      }

      Prop("currentUserName") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.currentUserName = value ?: "You"
      }

      Prop("currentUserHandle") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.currentUserHandle = value ?: "@"
      }

      // Freezes the Compose-local 40s "Cancel (Ns)" countdown while the
      // passkey/WebAuthn modal is up (manual signature is user-paced).
      Prop("signing") { view: NativeWithdrawFundsExpoView, value: Boolean? ->
        view.viewModel.signing = value ?: false
      }

      // Sent-transfer detail status (Figma 7585-9703 / 7585-9891):
      // "pending" | "completed" | "failed".
      Prop("txStatus") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.txStatus = value ?: "pending"
      }

      // Best-effort pending ETA text ("3 minutes...") on the detail Status row.
      Prop("statusRemaining") { view: NativeWithdrawFundsExpoView, value: String? ->
        view.viewModel.statusRemaining = value ?: ""
      }
    }
  }
}
