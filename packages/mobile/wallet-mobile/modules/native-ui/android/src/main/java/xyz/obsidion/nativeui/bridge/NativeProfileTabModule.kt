package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.profile.ProfileTabContentView
import xyz.obsidion.nativeui.screens.profile.ProfileTabViewModel

/**
 * Kotlin port of ios/Bridge/Profile/{NativeProfileTabModule,
 * NativeProfileTabExpoView}.swift — the Profile stack screen. Props / events /
 * payload keys match the iOS definition exactly.
 */
class NativeProfileTabExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ProfileTabViewModel()

  private val onBack by EventDispatcher()
  private val onShowTagQR by EventDispatcher()
  private val onReferralTap by EventDispatcher()
  private val onAccountPrivacyTap by EventDispatcher()
  private val onSecurityPrivacyTap by EventDispatcher()
  private val onSecretKeyTap by EventDispatcher()
  private val onNotificationsToggle by EventDispatcher()
  private val onOpenExternalUrl by EventDispatcher()
  private val onResetTap by EventDispatcher()

  @Composable
  override fun Content() {
    ProfileTabContentView(
      viewModel = viewModel,
      onBack = { onBack(emptyMap()) },
      onShowTagQR = { onShowTagQR(emptyMap()) },
      onReferralTap = { onReferralTap(emptyMap()) },
      onAccountPrivacyTap = { onAccountPrivacyTap(emptyMap()) },
      onSecurityPrivacyTap = { onSecurityPrivacyTap(emptyMap()) },
      onSecretKeyTap = { onSecretKeyTap(emptyMap()) },
      onNotificationsToggle = { enabled -> onNotificationsToggle(mapOf("enabled" to enabled)) },
      onOpenExternalUrl = { kind -> onOpenExternalUrl(mapOf("kind" to kind)) },
      onResetTap = { onResetTap(emptyMap()) },
    )
  }
}

class NativeProfileTabModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeProfileTab")

    View(NativeProfileTabExpoView::class) {
      Events(
        "onBack",
        "onShowTagQR",
        "onReferralTap",
        "onAccountPrivacyTap",
        "onSecurityPrivacyTap",
        "onSecretKeyTap",
        "onNotificationsToggle",
        "onOpenExternalUrl",
        "onResetTap",
      )

      Prop("visible") { view: NativeProfileTabExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("tag") { view: NativeProfileTabExpoView, tag: String? ->
        // `null` / empty string means "no tag claimed yet" — renders the CTA.
        view.viewModel.tag = if (tag.isNullOrEmpty()) null else tag
      }

      Prop("referralEnabled") { view: NativeProfileTabExpoView, enabled: Boolean? ->
        view.viewModel.referralEnabled = enabled ?: false
      }

      Prop("referralAmountLabel") { view: NativeProfileTabExpoView, label: String? ->
        view.viewModel.referralAmountLabel = label ?: ""
      }

      Prop("referralPerInviteLabel") { view: NativeProfileTabExpoView, label: String? ->
        view.viewModel.referralPerInviteLabel = label ?: ""
      }

      Prop("notificationsEnabled") { view: NativeProfileTabExpoView, enabled: Boolean? ->
        view.viewModel.notificationsEnabled = enabled ?: false
      }

      Prop("appVersion") { view: NativeProfileTabExpoView, version: String? ->
        view.viewModel.appVersion = version ?: ""
      }

      Prop("securityHasIssues") { view: NativeProfileTabExpoView, hasIssues: Boolean? ->
        view.viewModel.securityHasIssues = hasIssues ?: false
      }
    }
  }
}
