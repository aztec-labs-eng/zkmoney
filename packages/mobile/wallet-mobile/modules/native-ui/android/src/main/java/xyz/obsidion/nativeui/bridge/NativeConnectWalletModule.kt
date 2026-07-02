package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.onboarding.connectwallet.ConnectWalletContentView
import xyz.obsidion.nativeui.screens.onboarding.connectwallet.ConnectWalletViewModel
import xyz.obsidion.nativeui.screens.onboarding.connectwallet.WalletItem

/**
 * Android port of
 * ios/Bridge/Onboarding/ConnectWallet/NativeConnectWalletModule.swift +
 * NativeConnectWalletExpoView.swift. Same Name, Events and Props (the
 * `wallets` prop decodes the same loosely-typed dictionaries, dropping
 * entries without an id + name).
 */
class NativeConnectWalletExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ConnectWalletViewModel()

  private val onWalletTap by EventDispatcher()
  private val onOtherWalletsTap by EventDispatcher()
  private val onTransferManuallyTap by EventDispatcher()
  private val onBack by EventDispatcher()

  @Composable
  override fun Content() {
    ConnectWalletContentView(
      viewModel = viewModel,
      onWalletTap = { id -> onWalletTap(mapOf("id" to id)) },
      onOtherWalletsTap = { onOtherWalletsTap(emptyMap()) },
      onTransferManuallyTap = { onTransferManuallyTap(emptyMap()) },
      onBack = { onBack(emptyMap()) },
    )
  }
}

class NativeConnectWalletModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeConnectWallet")

    View(NativeConnectWalletExpoView::class) {
      Events(
        "onWalletTap",
        "onOtherWalletsTap",
        "onTransferManuallyTap",
        "onBack",
      )

      Prop("visible") { view: NativeConnectWalletExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("wallets") { view: NativeConnectWalletExpoView, wallets: List<Map<String, Any?>>? ->
        view.viewModel.wallets = (wallets ?: emptyList()).mapNotNull { dict ->
          val id = dict["id"] as? String ?: return@mapNotNull null
          val name = dict["name"] as? String ?: return@mapNotNull null
          WalletItem(
            id = id,
            name = name,
            imageUrl = dict["imageUrl"] as? String,
            isConnected = dict["isConnected"] as? Boolean ?: false,
            isRecent = dict["isRecent"] as? Boolean ?: false,
          )
        }
      }

      Prop("connectionStatus") { view: NativeConnectWalletExpoView, status: String? ->
        view.viewModel.connectionStatus = status ?: "disconnected"
      }

      Prop("connectedWalletId") { view: NativeConnectWalletExpoView, walletId: String? ->
        view.viewModel.connectedWalletId = walletId
      }
    }
  }
}
