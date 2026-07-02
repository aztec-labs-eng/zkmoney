package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.onboarding.v2.OnboardingV2WelcomeView
import xyz.obsidion.nativeui.screens.onboarding.v2.OnboardingV2WelcomeViewModel

/**
 * Android port of ios/Bridge/OnboardingV2/NativeOnboardingV2WelcomeModule.swift +
 * NativeOnboardingV2WelcomeExpoView.swift. Same Name, Events and Props.
 */
class NativeOnboardingV2WelcomeExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = OnboardingV2WelcomeViewModel()

  private val onContinue by EventDispatcher()
  private val onExit by EventDispatcher()

  @Composable
  override fun Content() {
    OnboardingV2WelcomeView(
      viewModel = viewModel,
      onContinue = { onContinue(emptyMap()) },
      onExit = { onExit(emptyMap()) },
    )
  }
}

class NativeOnboardingV2WelcomeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeOnboardingV2Welcome")

    View(NativeOnboardingV2WelcomeExpoView::class) {
      Events("onContinue", "onExit")

      Prop("handle") { view: NativeOnboardingV2WelcomeExpoView, value: String ->
        view.viewModel.handle = value
      }

      Prop("displayName") { view: NativeOnboardingV2WelcomeExpoView, value: String ->
        view.viewModel.displayName = value
      }
    }
  }
}
