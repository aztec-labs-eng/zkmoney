package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.onboarding.connectwallet.WalletItem
import xyz.obsidion.nativeui.screens.payments.receivefrometh.ReceiveWalletPickerContentView
import xyz.obsidion.nativeui.screens.payments.receivefrometh.ReceiveWalletPickerViewModel

/**
 * Android port of ios/Bridge/Payments/ReceiveFromEth/NativeReceiveWalletPickerModule.swift +
 * NativeReceiveWalletPickerExpoView.swift. Same Name, Events and Props (the
 * `wallets` prop decodes the same loosely-typed dictionaries, dropping
 * entries without an id + name).
 */
class NativeReceiveWalletPickerExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ReceiveWalletPickerViewModel()

  private val onWalletTap by EventDispatcher()
  private val onHelpTap by EventDispatcher()
  private val onBack by EventDispatcher()

  @Composable
  override fun Content() {
    ReceiveWalletPickerContentView(
      viewModel = viewModel,
      onWalletTap = { id -> onWalletTap(mapOf("id" to id)) },
      onHelpTap = { onHelpTap(emptyMap()) },
      onBack = { onBack(emptyMap()) },
    )
  }
}

class NativeReceiveWalletPickerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeReceiveWalletPicker")

    View(NativeReceiveWalletPickerExpoView::class) {
      Events(
        "onWalletTap",
        "onHelpTap",
        "onBack",
      )

      Prop("visible") { view: NativeReceiveWalletPickerExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("wallets") { view: NativeReceiveWalletPickerExpoView, wallets: List<Map<String, Any?>>? ->
        view.viewModel.wallets = (wallets ?: emptyList()).mapNotNull { dict ->
          val id = dict["id"] as? String ?: return@mapNotNull null
          val name = dict["name"] as? String ?: return@mapNotNull null
          WalletItem(
            id = id,
            name = name,
            imageUrl = dict["imageUrl"] as? String,
            isConnected = dict["isConnected"] as? Boolean ?: false,
            isRecent = dict["isRecent"] as? Boolean ?: false,
            logoName = dict["logoName"] as? String,
          )
        }
      }
    }
  }
}
