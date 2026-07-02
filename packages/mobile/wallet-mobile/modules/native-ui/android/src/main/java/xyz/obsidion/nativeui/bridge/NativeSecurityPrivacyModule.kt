package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.settings.securityprivacy.SecurityItemData
import xyz.obsidion.nativeui.screens.settings.securityprivacy.SecurityLevelValue
import xyz.obsidion.nativeui.screens.settings.securityprivacy.SecurityPrivacyContentView
import xyz.obsidion.nativeui.screens.settings.securityprivacy.SecurityPrivacyViewModel

/**
 * Kotlin port of ios/Bridge/Settings/SecurityPrivacy/{NativeSecurityPrivacyModule,
 * NativeSecurityPrivacyExpoView}.swift — the Security & Privacy settings
 * screen. Props / events / payload keys match the iOS definition exactly.
 */
class NativeSecurityPrivacyExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = SecurityPrivacyViewModel()

  private val onBack by EventDispatcher()
  private val onItemTap by EventDispatcher()
  private val onBiometricsToggle by EventDispatcher()
  private val onBackupAccountTap by EventDispatcher()

  @Composable
  override fun Content() {
    SecurityPrivacyContentView(
      viewModel = viewModel,
      onBack = { onBack(emptyMap()) },
      onItemTap = { key -> onItemTap(mapOf("key" to key)) },
      onBiometricsToggle = { enabled -> onBiometricsToggle(mapOf("enabled" to enabled)) },
      onBackupAccountTap = { onBackupAccountTap(emptyMap()) },
    )
  }
}

class NativeSecurityPrivacyModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeSecurityPrivacy")

    View(NativeSecurityPrivacyExpoView::class) {
      Events("onBack", "onItemTap", "onBiometricsToggle", "onBackupAccountTap")

      Prop("visible") { view: NativeSecurityPrivacyExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("level") { view: NativeSecurityPrivacyExpoView, level: String? ->
        view.viewModel.level = SecurityLevelValue.from(level)
      }

      Prop("authenticationItems") { view: NativeSecurityPrivacyExpoView, itemsJson: String? ->
        view.viewModel.authenticationItems = SecurityItemData.parse(itemsJson)
      }

      Prop("backupItems") { view: NativeSecurityPrivacyExpoView, itemsJson: String? ->
        view.viewModel.backupItems = SecurityItemData.parse(itemsJson)
      }

      Prop("isRecovering") { view: NativeSecurityPrivacyExpoView, isRecovering: Boolean? ->
        view.viewModel.isRecovering = isRecovering ?: false
      }

      Prop("recoveryStatus") { view: NativeSecurityPrivacyExpoView, recoveryStatus: String? ->
        view.viewModel.recoveryStatus = recoveryStatus ?: ""
      }
    }
  }
}
