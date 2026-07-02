package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.payments.addcontactsheet.AddContactSheetView
import xyz.obsidion.nativeui.screens.payments.addcontactsheet.AddContactSheetViewModel

/**
 * Kotlin port of ios/Bridge/Payments/AddContactSheet/NativeAddContactSheetModule.swift +
 * NativeAddContactSheetExpoView.swift.
 */
class NativeAddContactSheetExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = AddContactSheetViewModel()

  private val onDismiss by EventDispatcher()
  private val onSubmit by EventDispatcher()
  private val onContactTap by EventDispatcher()
  private val onDirectoryTap by EventDispatcher()

  @Composable
  override fun Content() {
    AddContactSheetView(
      viewModel = viewModel,
      onDismiss = { onDismiss(emptyMap()) },
      onContactTap = { id, name, tag ->
        onContactTap(mapOf("id" to id, "name" to name, "tag" to tag))
      },
      onDirectoryTap = { id, name, tag ->
        onDirectoryTap(mapOf("id" to id, "name" to name, "tag" to tag))
      },
      onSubmit = { tag, name ->
        onSubmit(mapOf("tag" to tag, "name" to name))
      },
    )
  }
}

class NativeAddContactSheetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeAddContactSheet")

    View(NativeAddContactSheetExpoView::class) {
      Events(
        "onDismiss",
        "onSubmit",
        "onContactTap",
        "onDirectoryTap",
      )

      Prop("visible") { view: NativeAddContactSheetExpoView, visible: Boolean? ->
        view.viewModel.setVisibleFromProp(visible ?: false)
      }

      Prop("initialTag") { view: NativeAddContactSheetExpoView, initialTag: String? ->
        view.viewModel.applyInitialTag(initialTag ?: "")
      }

      Prop("isResolving") { view: NativeAddContactSheetExpoView, isResolving: Boolean? ->
        view.viewModel.isResolving = isResolving ?: false
      }

      Prop("errorMessage") { view: NativeAddContactSheetExpoView, errorMessage: String? ->
        view.viewModel.errorMessage = errorMessage ?: ""
      }

      Prop("savedContacts") { view: NativeAddContactSheetExpoView, json: String? ->
        view.viewModel.savedContacts = decodeContactList(json)
      }

      Prop("directoryContacts") { view: NativeAddContactSheetExpoView, json: String? ->
        view.viewModel.directoryContacts = decodeContactList(json)
      }
    }
  }
}
