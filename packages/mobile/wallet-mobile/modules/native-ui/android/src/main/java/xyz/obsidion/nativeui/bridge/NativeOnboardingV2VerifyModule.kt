package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.onboarding.v2.OnboardingV2VerifyPasskeyView
import xyz.obsidion.nativeui.screens.onboarding.v2.OnboardingV2VerifyViewModel

/**
 * Android port of ios/Bridge/OnboardingV2/NativeOnboardingV2VerifyModule.swift +
 * NativeOnboardingV2VerifyExpoView.swift. Same Name, Events and Props.
 */
class NativeOnboardingV2VerifyExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = OnboardingV2VerifyViewModel()

  private val onUsePasskey by EventDispatcher()
  private val onExit by EventDispatcher()

  @Composable
  override fun Content() {
    OnboardingV2VerifyPasskeyView(
      viewModel = viewModel,
      onUsePasskey = { onUsePasskey(emptyMap()) },
      onExit = { onExit(emptyMap()) },
    )
  }
}

class NativeOnboardingV2VerifyModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeOnboardingV2Verify")

    View(NativeOnboardingV2VerifyExpoView::class) {
      Events("onUsePasskey", "onExit")

      Prop("isLoading") { view: NativeOnboardingV2VerifyExpoView, value: Boolean ->
        view.viewModel.isLoading = value
      }
    }
  }
}
