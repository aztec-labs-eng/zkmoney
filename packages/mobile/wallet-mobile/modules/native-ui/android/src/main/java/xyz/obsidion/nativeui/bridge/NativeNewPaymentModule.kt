package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import org.json.JSONArray
import xyz.obsidion.nativeui.models.ContactOption
import xyz.obsidion.nativeui.screens.payments.newpayment.NewPaymentContentView
import xyz.obsidion.nativeui.screens.payments.newpayment.NewPaymentViewModel

/**
 * Kotlin port of ios/Bridge/Payments/NewPayment/NativeNewPaymentModule.swift +
 * NativeNewPaymentExpoView.swift.
 */
class NativeNewPaymentExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = NewPaymentViewModel()

  private val onBack by EventDispatcher()
  private val onContactTap by EventDispatcher()
  private val onAddContactTap by EventDispatcher()
  private val onResolveTagRequest by EventDispatcher()
  private val onGoToContactsTap by EventDispatcher()
  private val onPaymentMethodTap by EventDispatcher()
  private val onDepositTap by EventDispatcher()

  @Composable
  override fun Content() {
    NewPaymentContentView(
      viewModel = viewModel,
      onBack = { onBack(emptyMap()) },
      onContactTap = { contact ->
        onContactTap(
          mapOf(
            "id" to contact.id,
            "name" to contact.name,
            "tag" to contact.tag,
            "address" to (contact.address ?: ""),
            "addressKind" to (contact.addressKind ?: "aztec-l2"),
          ),
        )
      },
      onAddContactTap = { tag -> onAddContactTap(mapOf("tag" to tag)) },
      onResolveTagRequest = { tag -> onResolveTagRequest(mapOf("tag" to tag)) },
      onGoToContactsTap = { onGoToContactsTap(emptyMap()) },
      onPaymentMethodTap = { id -> onPaymentMethodTap(mapOf("id" to id)) },
      onDepositTap = { onDepositTap(emptyMap()) },
    )
  }
}

class NativeNewPaymentModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeNewPayment")

    View(NativeNewPaymentExpoView::class) {
      Events(
        "onBack",
        "onContactTap",
        "onAddContactTap",
        "onResolveTagRequest",
        "onGoToContactsTap",
        "onPaymentMethodTap",
        "onDepositTap",
      )

      Prop("visible") { view: NativeNewPaymentExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("showBack") { view: NativeNewPaymentExpoView, showBack: Boolean? ->
        view.viewModel.showBack = showBack ?: true
      }

      Prop("variant") { view: NativeNewPaymentExpoView, value: String? ->
        view.viewModel.variant = if (!value.isNullOrEmpty()) value else "send"
      }

      Prop("resolvedTag") { view: NativeNewPaymentExpoView, value: String? ->
        val trimmed = value?.trim()
        view.viewModel.resolvedTag = if (!trimmed.isNullOrEmpty()) trimmed else null
      }

      Prop("resolveStatus") { view: NativeNewPaymentExpoView, value: String? ->
        val trimmed = value?.trim()
        view.viewModel.resolveStatus = if (!trimmed.isNullOrEmpty()) trimmed else null
      }

      Prop("isSavingContact") { view: NativeNewPaymentExpoView, value: Boolean? ->
        view.viewModel.isSavingContact = value ?: false
      }

      Prop("saveErrorMessage") { view: NativeNewPaymentExpoView, value: String? ->
        val trimmed = value?.trim()
        view.viewModel.saveErrorMessage = if (!trimmed.isNullOrEmpty()) trimmed else null
      }

      Prop("contacts") { view: NativeNewPaymentExpoView, json: String? ->
        view.viewModel.contacts = decodeContactList(json)
      }
    }
  }
}

/**
 * JSON helper — same wire shape used by the iOS ContactJSON decoders across
 * NativeNewPayment / NativeContacts / NativeAddContactSheet.
 */
internal fun decodeContactList(json: String?): List<ContactOption> {
  if (json.isNullOrEmpty()) return emptyList()
  return try {
    val array = JSONArray(json)
    (0 until array.length()).map { ContactOption.fromJson(array.getJSONObject(it)) }
  } catch (e: Exception) {
    emptyList()
  }
}
