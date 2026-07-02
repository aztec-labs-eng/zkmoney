package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.settings.edittagsheet.EditTagSheetContentView
import xyz.obsidion.nativeui.screens.settings.edittagsheet.EditTagSheetViewModel

/**
 * Kotlin port of ios/Bridge/Settings/EditTagSheet/
 * {NativeEditTagSheetModule,NativeEditTagSheetExpoView}.swift — the "Choose a
 * new tag" bottom sheet on Settings. Props / events / payload keys match the
 * iOS definition exactly.
 */
class NativeEditTagSheetExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = EditTagSheetViewModel()

  private val onDismiss by EventDispatcher()
  private val onSubmit by EventDispatcher()

  @Composable
  override fun Content() {
    EditTagSheetContentView(
      viewModel = viewModel,
      onDismiss = { onDismiss(emptyMap()) },
      onSubmit = { tag -> onSubmit(mapOf("tag" to tag)) },
    )
  }
}

class NativeEditTagSheetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeEditTagSheet")

    View(NativeEditTagSheetExpoView::class) {
      Events("onDismiss", "onSubmit")

      Prop("visible") { view: NativeEditTagSheetExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("initialTag") { view: NativeEditTagSheetExpoView, initialTag: String? ->
        view.viewModel.applyInitialTag(initialTag ?: "")
      }

      Prop("isSubmitting") { view: NativeEditTagSheetExpoView, isSubmitting: Boolean? ->
        view.viewModel.isSubmitting = isSubmitting ?: false
      }

      Prop("errorMessage") { view: NativeEditTagSheetExpoView, errorMessage: String? ->
        view.viewModel.errorMessage = errorMessage ?: ""
      }
    }
  }
}
