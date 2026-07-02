package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.components.ErrorStateView
import xyz.obsidion.nativeui.screens.shared.ErrorScreenViewModel

class NativeErrorScreenExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ErrorScreenViewModel()

  private val onAction by EventDispatcher()
  private val onDismiss by EventDispatcher()

  @Composable
  override fun Content() {
    ErrorStateView(
      primaryText = viewModel.primaryText,
      secondaryText = viewModel.secondaryText,
      buttonLabel = viewModel.buttonLabel,
      onAction = { onAction(emptyMap()) },
      onDismiss = if (viewModel.dismissable) ({ onDismiss(emptyMap()) }) else null,
    )
  }
}

class NativeErrorScreenModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeErrorScreen")

    View(NativeErrorScreenExpoView::class) {
      Events("onAction", "onDismiss")

      Prop("primaryText") { view: NativeErrorScreenExpoView, primaryText: String? ->
        view.viewModel.primaryText = primaryText ?: ""
      }

      Prop("secondaryText") { view: NativeErrorScreenExpoView, secondaryText: String? ->
        view.viewModel.secondaryText = secondaryText ?: ""
      }

      Prop("buttonLabel") { view: NativeErrorScreenExpoView, buttonLabel: String? ->
        view.viewModel.buttonLabel = buttonLabel ?: ""
      }

      // Same semantics as iOS: callers pass dismissable={true} to render the
      // close button because Expo can't introspect whether onDismiss is wired.
      Prop("dismissable") { view: NativeErrorScreenExpoView, dismissable: Boolean? ->
        view.viewModel.dismissable = dismissable ?: false
      }
    }
  }
}
