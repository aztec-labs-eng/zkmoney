package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import org.json.JSONArray
import org.json.JSONObject
import xyz.obsidion.nativeui.models.ContactChatMessage
import xyz.obsidion.nativeui.models.ContactChatMessageDTO
import xyz.obsidion.nativeui.models.ContactPayloadDTO
import xyz.obsidion.nativeui.models.colorFromHex
import xyz.obsidion.nativeui.screens.payments.contactdetail.ContactDetailContentView
import xyz.obsidion.nativeui.screens.payments.contactdetail.ContactDetailViewModel

/**
 * Kotlin port of ios/Bridge/Payments/ContactDetail/NativeContactDetailModule.swift +
 * NativeContactDetailExpoView.swift.
 */
class NativeContactDetailExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ContactDetailViewModel()

  private val onBack by EventDispatcher()
  private val onSend by EventDispatcher()
  private val onRequest by EventDispatcher()
  private val onDeposit by EventDispatcher()
  private val onWithdraw by EventDispatcher()
  private val onCancelRequest by EventDispatcher()
  private val onCancelPayment by EventDispatcher()
  private val onAcceptRequest by EventDispatcher()
  private val onDeclineRequest by EventDispatcher()
  private val onBridgeTxTap by EventDispatcher()
  private val onDeleteContact by EventDispatcher()
  private val onSeeAllTransactions by EventDispatcher()

  @Composable
  override fun Content() {
    ContactDetailContentView(
      viewModel = viewModel,
      onBack = { onBack(emptyMap()) },
      onSend = { onSend(emptyMap()) },
      onRequest = { onRequest(emptyMap()) },
      onDeposit = { onDeposit(emptyMap()) },
      onWithdraw = { onWithdraw(emptyMap()) },
      onCancelRequest = { id -> onCancelRequest(mapOf("id" to id)) },
      onCancelPayment = { id -> onCancelPayment(mapOf("id" to id)) },
      onAcceptRequest = { id -> onAcceptRequest(mapOf("id" to id)) },
      onDeclineRequest = { id -> onDeclineRequest(mapOf("id" to id)) },
      onBridgeTxTap = { id -> onBridgeTxTap(mapOf("id" to id)) },
      onDeleteContact = { onDeleteContact(emptyMap()) },
      onSeeAllTransactions = { onSeeAllTransactions(emptyMap()) },
    )
  }
}

class NativeContactDetailModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeContactDetail")

    View(NativeContactDetailExpoView::class) {
      Events(
        "onBack",
        "onSend",
        "onRequest",
        "onDeposit",
        "onWithdraw",
        "onCancelRequest",
        "onCancelPayment",
        "onAcceptRequest",
        "onDeclineRequest",
        "onBridgeTxTap",
        "onDeleteContact",
        "onSeeAllTransactions",
      )

      Prop("visible") { view: NativeContactDetailExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("contact") { view: NativeContactDetailExpoView, json: String? ->
        if (json.isNullOrEmpty()) return@Prop
        try {
          val dto = ContactPayloadDTO.fromJson(JSONObject(json))
          view.viewModel.contact = dto.resolved
        } catch (e: Exception) {
          // Mirror iOS: a malformed payload leaves the previous contact.
        }
      }

      Prop("messages") { view: NativeContactDetailExpoView, json: String? ->
        view.viewModel.messages = decodeChatMessages(json)
      }

      Prop("currentUserName") { view: NativeContactDetailExpoView, name: String? ->
        view.viewModel.currentUserName = name ?: "You"
      }

      Prop("currentUserHandle") { view: NativeContactDetailExpoView, handle: String? ->
        view.viewModel.currentUserHandle = handle ?: ""
      }

      Prop("currentUserAvatarColorHex") { view: NativeContactDetailExpoView, hex: List<String>? ->
        val colors = (hex ?: listOf("#A000FF", "#0099FF")).map { colorFromHex(it) }
        view.viewModel.currentUserAvatarColors = colors
      }
    }
  }
}

/** Decodes the chat-message wire array; malformed input → empty list. */
private fun decodeChatMessages(json: String?): List<ContactChatMessage> {
  if (json.isNullOrEmpty()) return emptyList()
  return try {
    val array = JSONArray(json)
    (0 until array.length()).mapNotNull {
      ContactChatMessageDTO.fromJson(array.getJSONObject(it)).resolved
    }
  } catch (e: Exception) {
    emptyList()
  }
}
