package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.onboarding.boot.BootLoadingContentView
import xyz.obsidion.nativeui.screens.onboarding.boot.BootLoadingViewModel

/**
 * Android port of ios/Bridge/Boot/NativeBootLoadingModule.swift +
 * NativeBootLoadingExpoView.swift. Same Name, Events and Props.
 */
class NativeBootLoadingExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = BootLoadingViewModel()

  private val onResetTap by EventDispatcher()
  private val onDismissComplete by EventDispatcher()
  private val onRetryUnlock by EventDispatcher()

  @Composable
  override fun Content() {
    BootLoadingContentView(
      viewModel = viewModel,
      onResetTap = { onResetTap(emptyMap()) },
      onDismissComplete = { onDismissComplete(emptyMap()) },
      onRetryUnlock = { onRetryUnlock(emptyMap()) },
    )
  }
}

class NativeBootLoadingModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeBootLoading")

    View(NativeBootLoadingExpoView::class) {
      Events("onResetTap", "onDismissComplete", "onRetryUnlock")

      Prop("errorMessage") { view: NativeBootLoadingExpoView, value: String? ->
        view.viewModel.errorMessage = value ?: ""
      }

      Prop("loadingStage") { view: NativeBootLoadingExpoView, value: String? ->
        view.viewModel.loadingStage = value ?: ""
      }

      Prop("isDismissing") { view: NativeBootLoadingExpoView, value: Boolean? ->
        view.viewModel.isDismissing = value ?: false
      }

      Prop("unlockErrorMessage") { view: NativeBootLoadingExpoView, value: String? ->
        view.viewModel.unlockErrorMessage = value ?: ""
      }
    }
  }
}
