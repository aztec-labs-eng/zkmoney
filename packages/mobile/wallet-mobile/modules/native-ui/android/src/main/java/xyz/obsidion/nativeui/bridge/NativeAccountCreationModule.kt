package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.onboarding.AccountCreationContentView
import xyz.obsidion.nativeui.screens.onboarding.AccountCreationViewModel

/**
 * Android port of
 * ios/Bridge/Onboarding/AccountCreation/NativeAccountCreationModule.swift +
 * NativeAccountCreationExpoView.swift. Same Name, Events and Props.
 */
class NativeAccountCreationExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = AccountCreationViewModel()

  private val onCreateTap by EventDispatcher()

  @Composable
  override fun Content() {
    AccountCreationContentView(
      viewModel = viewModel,
      onCreateTap = { onCreateTap(emptyMap()) },
    )
  }
}

class NativeAccountCreationModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeAccountCreation")

    View(NativeAccountCreationExpoView::class) {
      Events("onCreateTap")

      Prop("isCreating") { view: NativeAccountCreationExpoView, value: Boolean? ->
        view.viewModel.isCreating = value ?: false
      }

      Prop("status") { view: NativeAccountCreationExpoView, value: String? ->
        view.viewModel.status = value ?: ""
      }

      Prop("progress") { view: NativeAccountCreationExpoView, value: Double? ->
        view.viewModel.progress = value ?: 0.0
      }

      Prop("error") { view: NativeAccountCreationExpoView, value: String? ->
        view.viewModel.error = value ?: ""
      }
    }
  }
}
