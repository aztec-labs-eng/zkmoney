package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.onboarding.v3.OnboardingV3Phase
import xyz.obsidion.nativeui.screens.onboarding.v3.OnboardingV3WelcomeContentView
import xyz.obsidion.nativeui.screens.onboarding.v3.OnboardingV3WelcomeVariant
import xyz.obsidion.nativeui.screens.onboarding.v3.OnboardingV3WelcomeViewModel

/**
 * Android port of ios/Bridge/OnboardingV3/NativeOnboardingV3WelcomeModule.swift +
 * NativeOnboardingV3WelcomeExpoView.swift. Same Name, Events and Props.
 */
class NativeOnboardingV3WelcomeExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = OnboardingV3WelcomeViewModel()

  private val onLetsGo by EventDispatcher()
  private val onCreateAccount by EventDispatcher()
  private val onJoinWaitlist by EventDispatcher()
  private val onLogIn by EventDispatcher()
  private val onSelectAccount by EventDispatcher()
  private val onTypeTagManually by EventDispatcher()
  private val onSubmitTag by EventDispatcher()
  private val onClaimTag by EventDispatcher()
  private val onDismissAccountPicker by EventDispatcher()
  private val onShowAllPasskeys by EventDispatcher()
  private val onSecurityKeyWarningAck by EventDispatcher()
  private val onSecurityKeyWarningDecline by EventDispatcher()

  @Composable
  override fun Content() {
    OnboardingV3WelcomeContentView(
      viewModel = viewModel,
      onLetsGo = { onLetsGo(emptyMap()) },
      onCreateAccount = { onCreateAccount(emptyMap()) },
      onJoinWaitlist = { onJoinWaitlist(emptyMap()) },
      onLogIn = { onLogIn(emptyMap()) },
      onSelectAccount = { tag -> onSelectAccount(mapOf("usertag" to tag)) },
      onTypeTagManually = { onTypeTagManually(emptyMap()) },
      onSubmitTag = { tag -> onSubmitTag(mapOf("tag" to tag)) },
      onClaimTag = { onClaimTag(emptyMap()) },
      onDismissAccountPicker = { onDismissAccountPicker(emptyMap()) },
      onShowAllPasskeys = { onShowAllPasskeys(emptyMap()) },
      onSecurityKeyWarningAck = { onSecurityKeyWarningAck(emptyMap()) },
      onSecurityKeyWarningDecline = { onSecurityKeyWarningDecline(emptyMap()) },
    )
  }
}

class NativeOnboardingV3WelcomeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeOnboardingV3Welcome")

    View(NativeOnboardingV3WelcomeExpoView::class) {
      Events(
        "onLetsGo",
        "onCreateAccount",
        "onJoinWaitlist",
        "onLogIn",
        "onSelectAccount",
        "onTypeTagManually",
        "onSubmitTag",
        "onClaimTag",
        "onDismissAccountPicker",
        "onShowAllPasskeys",
        "onSecurityKeyWarningAck",
        "onSecurityKeyWarningDecline",
      )

      Prop("variant") { view: NativeOnboardingV3WelcomeExpoView, value: String ->
        view.viewModel.variant = OnboardingV3WelcomeVariant.fromRaw(value)
      }

      Prop("usertag") { view: NativeOnboardingV3WelcomeExpoView, value: String ->
        view.viewModel.usertag = value
      }

      Prop("loginUsertag") { view: NativeOnboardingV3WelcomeExpoView, value: String ->
        view.viewModel.loginUsertag = value
      }

      Prop("savedUsertags") { view: NativeOnboardingV3WelcomeExpoView, value: List<String> ->
        view.viewModel.savedUsertags = value
      }

      Prop("phase") { view: NativeOnboardingV3WelcomeExpoView, value: String ->
        view.viewModel.phase = OnboardingV3Phase.fromRaw(value)
      }

      Prop("errorMessage") { view: NativeOnboardingV3WelcomeExpoView, value: String ->
        view.viewModel.errorMessage = value
      }

      Prop("showSecurityKeyWarning") { view: NativeOnboardingV3WelcomeExpoView, value: Boolean ->
        view.viewModel.showSecurityKeyWarning = value
      }
    }
  }
}
