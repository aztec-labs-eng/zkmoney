package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.onboarding.OnboardingContentView
import xyz.obsidion.nativeui.screens.onboarding.OnboardingViewModel

/**
 * Android port of ios/Bridge/Onboarding/Onboarding/NativeOnboardingModule.swift +
 * NativeOnboardingExpoView.swift. Same Name, Events and Props.
 */
class NativeOnboardingExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = OnboardingViewModel()

  private val onNext by EventDispatcher()
  private val onSkip by EventDispatcher()
  private val onCreateAccount by EventDispatcher()
  private val onClaimTag by EventDispatcher()
  private val onTagInputChanged by EventDispatcher()
  private val onMaybeLater by EventDispatcher()

  @Composable
  override fun Content() {
    OnboardingContentView(
      viewModel = viewModel,
      onNext = { onNext(emptyMap()) },
      onSkip = { onSkip(emptyMap()) },
      onCreateAccount = { onCreateAccount(emptyMap()) },
      onClaimTag = { onClaimTag(mapOf("tag" to viewModel.tagInput)) },
      onTagInputChanged = { text -> onTagInputChanged(mapOf("text" to text)) },
      onMaybeLater = { onMaybeLater(emptyMap()) },
    )
  }
}

class NativeOnboardingModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeOnboarding")

    View(NativeOnboardingExpoView::class) {
      Events(
        "onNext",
        "onSkip",
        "onCreateAccount",
        "onClaimTag",
        "onTagInputChanged",
        "onMaybeLater",
      )

      Prop("step") { view: NativeOnboardingExpoView, step: String? ->
        view.viewModel.step = step ?: "splash"
      }

      Prop("isCreating") { view: NativeOnboardingExpoView, value: Boolean? ->
        view.viewModel.isCreating = value ?: false
      }

      Prop("creationStatus") { view: NativeOnboardingExpoView, value: String? ->
        view.viewModel.creationStatus = value ?: ""
      }

      Prop("creationError") { view: NativeOnboardingExpoView, value: String? ->
        view.viewModel.creationError = value ?: ""
      }

      Prop("tagInput") { view: NativeOnboardingExpoView, value: String? ->
        view.viewModel.tagInput = value ?: ""
      }

      Prop("tagError") { view: NativeOnboardingExpoView, value: String? ->
        view.viewModel.tagError = value ?: ""
      }

      Prop("isRegistering") { view: NativeOnboardingExpoView, value: Boolean? ->
        view.viewModel.isRegistering = value ?: false
      }
    }
  }
}
