package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.onboarding.v3.OnboardingV3TutorialContentView
import xyz.obsidion.nativeui.screens.onboarding.v3.OnboardingV3TutorialViewModel

/**
 * Android port of ios/Bridge/OnboardingV3/NativeOnboardingV3TutorialModule.swift +
 * NativeOnboardingV3TutorialExpoView.swift. Same Name, Events and Props.
 */
class NativeOnboardingV3TutorialExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = OnboardingV3TutorialViewModel()

  private val onComplete by EventDispatcher()

  @Composable
  override fun Content() {
    OnboardingV3TutorialContentView(
      viewModel = viewModel,
      onComplete = { onComplete(emptyMap()) },
    )
  }
}

class NativeOnboardingV3TutorialModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeOnboardingV3Tutorial")

    View(NativeOnboardingV3TutorialExpoView::class) {
      Events("onComplete")

      Prop("usertag") { view: NativeOnboardingV3TutorialExpoView, value: String ->
        view.viewModel.usertag = value
      }
    }
  }
}
