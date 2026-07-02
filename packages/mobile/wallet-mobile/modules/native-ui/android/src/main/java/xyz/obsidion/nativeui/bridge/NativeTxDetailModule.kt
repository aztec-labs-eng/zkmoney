package xyz.obsidion.nativeui.bridge

import android.content.Context
import android.util.Log
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import org.json.JSONObject
import xyz.obsidion.nativeui.components.ActivityTxFlowKind
import xyz.obsidion.nativeui.components.ActivityTxLegKind
import xyz.obsidion.nativeui.components.TxRaceErrorReasonString
import xyz.obsidion.nativeui.components.TxRaceTerminalKind
import xyz.obsidion.nativeui.models.ContactPayloadDTO
import xyz.obsidion.nativeui.screens.activity.TxDetailViewModel
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTransactionDetailSheet
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxAvatar
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxBottomAction
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxDetail
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxHighLevelStatus
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxInfoRow
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxKind
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxLegRow
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxPaylinkInfo
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxState
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxStep
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ActivityTxStepStatus
import xyz.obsidion.nativeui.screens.activity.transactiondetail.PaylinkStatusKind
import xyz.obsidion.nativeui.screens.activity.transactiondetail.ProvingPhase
import xyz.obsidion.nativeui.screens.activity.transactiondetail.RowRemediationState

/**
 * Kotlin port of ios/Bridge/TxDetail/{NativeTxDetailModule,NativeTxDetailExpoView}.swift —
 * the activity-row transaction-detail sheet bridge. The `detail` prop carries
 * a JSON-encoded `NativeTxDetailDTO`; the decode logic mirrors the Swift
 * `toActivityTxDetail` mapping (and its fallback defaults) field-for-field.
 */
class NativeTxDetailExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = TxDetailViewModel()

  private val onClose by EventDispatcher()
  private val onRequestRowCancel by EventDispatcher()
  private val onOpenExplorer by EventDispatcher()
  private val onCopyLink by EventDispatcher()
  private val onShareLink by EventDispatcher()
  private val onRefund by EventDispatcher()
  private val onShowContact by EventDispatcher()
  private val onCancelReclaim by EventDispatcher()

  @Composable
  override fun Content() {
    val detail = viewModel.detail
    if (detail != null) {
      ActivityTransactionDetailSheet(
        detail = detail,
        onClose = { onClose(emptyMap()) },
        onCopyLink = { onCopyLink(emptyMap()) },
        onShareLink = { onShareLink(emptyMap()) },
        // One sheet slot, two RN events: the live refund flow listens on
        // `onRefund`; the dormant PaylinkRefundController on `onCancelReclaim`.
        // Consumers subscribe to exactly one, so firing both is safe.
        onCancelReclaim = {
          onRefund(emptyMap())
          onCancelReclaim(emptyMap())
        },
        onRequestRowCancel = { onRequestRowCancel(emptyMap()) },
        onOpenExplorer = { url -> onOpenExplorer(mapOf("url" to url)) },
        onShowContact = { onShowContact(emptyMap()) },
      )
    }
    // iOS renders Color.clear while detail == nil; the empty ComposeView is
    // the Android equivalent.
  }

  companion object {
    /** Mirror of `NativeTxDetailExpoView.decode` — a malformed payload yields null. */
    fun decode(json: String?): ActivityTxDetail? {
      if (json.isNullOrEmpty()) return null
      return try {
        toActivityTxDetail(JSONObject(json))
      } catch (e: Exception) {
        Log.w("NativeTxDetail", "Failed to decode detail: $e")
        null
      }
    }

    private fun toActivityTxDetail(obj: JSONObject): ActivityTxDetail {
      val kind = when (obj.getString("kind")) {
        "deposit" -> ActivityTxKind.Deposit
        "withdrawal" -> ActivityTxKind.Withdrawal
        "transferSent" -> ActivityTxKind.TransferSent
        "transferReceived" -> ActivityTxKind.TransferReceived
        "paylink" -> ActivityTxKind.Paylink
        else -> ActivityTxKind.TransferSent
      }

      val state = decodeState(obj.getJSONObject("state"))

      val stepsArray = obj.optJSONArray("steps")
      val steps = if (stepsArray == null) {
        emptyList()
      } else {
        (0 until stepsArray.length()).map { i ->
          val stepObj = stepsArray.getJSONObject(i)
          ActivityTxStep(
            label = stepObj.getString("label"),
            status = when (stepObj.getString("status")) {
              "done" -> ActivityTxStepStatus.Done
              "active" -> ActivityTxStepStatus.Active
              else -> ActivityTxStepStatus.Upcoming
            },
            trailing = stepObj.optStringOrNull("trailing"),
          )
        }
      }

      val leg = decodeLeg(obj.optStringOrNull("leg"))

      val legsArray = obj.optJSONArray("legs")
      val legs = if (legsArray == null) {
        emptyList()
      } else {
        (0 until legsArray.length()).map { i ->
          val legObj = legsArray.getJSONObject(i)
          ActivityTxLegRow(
            id = legObj.getString("id"),
            leg = decodeLeg(legObj.getString("leg")),
            state = decodeState(legObj.getJSONObject("state")),
          )
        }
      }

      val infoRowsArray = obj.optJSONArray("infoRows")
      val infoRows = if (infoRowsArray == null) {
        null
      } else {
        (0 until infoRowsArray.length()).map { i ->
          val rowObj = infoRowsArray.getJSONObject(i)
          ActivityTxInfoRow(
            label = rowObj.getString("label"),
            value = rowObj.getString("value"),
            opensExplorer = rowObj.optBoolean("opensExplorer", false),
          )
        }
      }

      val paylinkObj = obj.optJSONObject("paylink")
      val paylinkInfo = paylinkObj?.let { p ->
        ActivityTxPaylinkInfo(
          claimURL = p.getString("claimURL"),
          claimURLSuffix = p.getString("claimURLSuffix"),
          claimMethod = p.getString("claimMethod"),
          claimableBy = p.getString("claimableBy"),
          createdAt = p.getString("createdOn"),
          expirationStatus = p.getString("expirationStatus"),
          refundEligible = p.optBoolean("refundEligible", false),
          refundLabel = p.optStringOrNull("refundLabel"),
          refundDisabledReason = p.optStringOrNull("refundDisabledReason"),
          paylinkStatus = PaylinkStatusKind.fromWire(p.optStringOrNull("paylinkStatus")),
        )
      }

      val bottomAction = when (obj.optStringOrNull("bottomAction")) {
        "none" -> ActivityTxBottomAction.None
        "viewOnEtherscan" -> ActivityTxBottomAction.ViewOnEtherscan
        "cancelReclaim" -> ActivityTxBottomAction.CancelReclaim
        else -> null
      }

      // Default to Send for legacy rows that omit `flowKind` — preserves the
      // legacy copy semantics unchanged.
      val flowKind = obj.optStringOrNull("flowKind")
        ?.let { ActivityTxFlowKind.fromRaw(it) }
        ?: ActivityTxFlowKind.Send

      // Contact identity (when the row's counterparty resolves to a saved
      // contact). Derives `heroAvatar` from the contact's gradient colors.
      val contact = obj.optJSONObject("contact")?.let { ContactPayloadDTO.fromJson(it).resolved }
      val heroAvatar = contact?.let { ActivityTxAvatar(name = it.name, colors = it.avatarColors) }

      return ActivityTxDetail(
        id = obj.getString("id"),
        kind = kind,
        counterparty = obj.getString("counterparty"),
        amount = obj.getString("amountFormatted"),
        createdOn = obj.getString("createdOn"),
        transactionId = obj.getString("transactionId"),
        state = state,
        steps = steps,
        paylink = paylinkInfo,
        infoRowsOverride = infoRows,
        heroAvatar = heroAvatar,
        contact = contact,
        bottomAction = bottomAction,
        explorerUrl = obj.optStringOrNull("explorerUrl"),
        leg = leg,
        flowKind = flowKind,
        canShowCancel = obj.optBoolean("canShowCancel", false),
        legs = legs,
        remediation = obj.optJSONObject("remediation")?.let { toRemediationState(it) },
        highLevelStatus = obj.optStringOrNull("highLevelStatus")
          ?.let { ActivityTxHighLevelStatus.fromRaw(it) },
      )
    }

    private fun toRemediationState(obj: JSONObject): RowRemediationState = RowRemediationState(
      inFlight = when (obj.optStringOrNull("inFlight")) {
        "cancel" -> ActivityTxLegKind.Cancel
        else -> null
      },
      provingPhase = obj.optStringOrNull("provingPhase")?.let { ProvingPhase.fromRaw(it) },
      terminalKind = obj.optJSONObject("terminal")?.let { toTerminalKind(it) },
      transitionalCopy = obj.optStringOrNull("transitionalCopy"),
      cancelFeeEstimate = obj.optStringOrNull("cancelFeeEstimate") ?: "—",
      originalStillPending = obj.optBoolean("originalStillPending", false),
      replacementTxHash = obj.optStringOrNull("replacementTxHash"),
      canCancel = obj.optBoolean("canCancel", false),
    )

    private fun toTerminalKind(obj: JSONObject): TxRaceTerminalKind? {
      val leg = decodeLeg(obj.optStringOrNull("leg"))
      // Default to Send when omitted (legacy + send-flow rows).
      val flow = obj.optStringOrNull("flowKind")
        ?.let { ActivityTxFlowKind.fromRaw(it) }
        ?: ActivityTxFlowKind.Send
      return when (obj.getString("state")) {
        "cancelledLocal" -> TxRaceTerminalKind.CancelledLocal
        "minedAsReplacement" -> TxRaceTerminalKind.MinedAsReplacement(kind = leg, flow = flow)
        "minedAsOriginal" -> TxRaceTerminalKind.MinedAsOriginal(
          kind = leg,
          flow = flow,
          viewTxLink = obj.optStringOrNull("viewTxLink"),
        )
        "alreadyMinedSkip" -> TxRaceTerminalKind.AlreadyMinedSkip(kind = leg, flow = flow)
        "bothFailed" -> TxRaceTerminalKind.BothFailed
        "submitError" -> TxRaceTerminalKind.SubmitError(
          reason = obj.optStringOrNull("reason")?.let { TxRaceErrorReasonString.fromRaw(it) },
        )
        "stillPending" -> TxRaceTerminalKind.StillPending
        else -> null
      }
    }

    private fun decodeLeg(raw: String?): ActivityTxLegKind = when (raw) {
      "cancel" -> ActivityTxLegKind.Cancel
      else -> ActivityTxLegKind.Send
    }

    private fun decodeState(obj: JSONObject): ActivityTxState = when (obj.getString("kind")) {
      "pending" -> ActivityTxState.Pending(
        progress = obj.optDouble("progress", 0.0),
        timeRemaining = obj.optStringOrNull("timeRemaining") ?: "",
      )
      "cancelled" -> ActivityTxState.Cancelled
      "replaced" -> ActivityTxState.Replaced
      "awaitingClaim" -> ActivityTxState.AwaitingClaim
      else -> ActivityTxState.Completed
    }
  }
}

class NativeTxDetailModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeTxDetail")

    View(NativeTxDetailExpoView::class) {
      Events(
        "onClose",
        "onRequestRowCancel",
        "onOpenExplorer",
        "onCopyLink",
        "onShareLink",
        "onRefund",
        "onShowContact",
        "onCancelReclaim",
      )

      Prop("detail") { view: NativeTxDetailExpoView, json: String? ->
        view.viewModel.detail = NativeTxDetailExpoView.decode(json)
      }
    }
  }
}
