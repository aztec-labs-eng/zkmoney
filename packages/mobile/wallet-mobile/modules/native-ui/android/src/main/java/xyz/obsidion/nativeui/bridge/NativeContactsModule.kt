package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.payments.contacts.ContactsView
import xyz.obsidion.nativeui.screens.payments.contacts.ContactsViewModel

/**
 * Kotlin port of ios/Bridge/Payments/Contacts/NativeContactsModule.swift +
 * NativeContactsExpoView.swift.
 */
class NativeContactsExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ContactsViewModel()

  private val onBack by EventDispatcher()
  private val onContactTap by EventDispatcher()
  private val onAddContactTap by EventDispatcher()
  private val onShowMyCode by EventDispatcher()

  @Composable
  override fun Content() {
    ContactsView(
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
      onAddContactTap = { onAddContactTap(emptyMap()) },
      onShowMyCode = { onShowMyCode(emptyMap()) },
    )
  }
}

class NativeContactsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeContacts")

    View(NativeContactsExpoView::class) {
      Events("onBack", "onContactTap", "onAddContactTap", "onShowMyCode")

      Prop("visible") { view: NativeContactsExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("contacts") { view: NativeContactsExpoView, json: String? ->
        view.viewModel.contacts = decodeContactList(json)
      }
    }
  }
}
