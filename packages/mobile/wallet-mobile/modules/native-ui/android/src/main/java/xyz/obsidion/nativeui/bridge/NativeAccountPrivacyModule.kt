package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.settings.accountprivacy.AccountPrivacyContentView
import xyz.obsidion.nativeui.screens.settings.accountprivacy.AccountPrivacyViewModel

/**
 * Kotlin port of ios/Bridge/Settings/AccountPrivacy/{NativeAccountPrivacyModule,
 * NativeAccountPrivacyExpoView}.swift — the Account & Privacy settings screen.
 * Props / events / payload keys match the iOS definition exactly.
 */
class NativeAccountPrivacyExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = AccountPrivacyViewModel()

  private val onBack by EventDispatcher()
  private val onEditAvatar by EventDispatcher()
  private val onEditTag by EventDispatcher()
  private val onEditEmail by EventDispatcher()
  private val onZkPassportTap by EventDispatcher()
  private val onLinkXAccount by EventDispatcher()
  private val onUnlinkXAccount by EventDispatcher()
  private val onDiscoverabilityToggle by EventDispatcher()

  @Composable
  override fun Content() {
    AccountPrivacyContentView(
      viewModel = viewModel,
      onBack = { onBack(emptyMap()) },
      onEditAvatar = { onEditAvatar(emptyMap()) },
      onEditTag = { onEditTag(emptyMap()) },
      onEditEmail = { onEditEmail(emptyMap()) },
      onZkPassportTap = { onZkPassportTap(emptyMap()) },
      onLinkXAccount = { onLinkXAccount(emptyMap()) },
      onUnlinkXAccount = { onUnlinkXAccount(emptyMap()) },
      onDiscoverabilityToggle = { enabled ->
        onDiscoverabilityToggle(mapOf("enabled" to enabled))
      },
    )
  }
}

class NativeAccountPrivacyModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeAccountPrivacy")

    View(NativeAccountPrivacyExpoView::class) {
      Events(
        "onBack",
        "onEditAvatar",
        "onEditTag",
        "onEditEmail",
        "onZkPassportTap",
        "onLinkXAccount",
        "onUnlinkXAccount",
        "onDiscoverabilityToggle",
      )

      Prop("visible") { view: NativeAccountPrivacyExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("tag") { view: NativeAccountPrivacyExpoView, tag: String? ->
        view.viewModel.tag = if (tag.isNullOrEmpty()) null else tag
      }

      Prop("emailMasked") { view: NativeAccountPrivacyExpoView, emailMasked: String? ->
        view.viewModel.emailMasked = emailMasked
      }

      Prop("zkPassportState") { view: NativeAccountPrivacyExpoView, state: String? ->
        view.viewModel.zkPassportState = state ?: "unverified"
      }

      Prop("xAccountState") { view: NativeAccountPrivacyExpoView, state: String? ->
        view.viewModel.xAccountState = state ?: "unlinked"
      }

      Prop("xHandle") { view: NativeAccountPrivacyExpoView, handle: String? ->
        view.viewModel.xHandle = handle
      }

      Prop("discoverable") { view: NativeAccountPrivacyExpoView, discoverable: Boolean? ->
        view.viewModel.discoverable = discoverable ?: false
      }
    }
  }
}
