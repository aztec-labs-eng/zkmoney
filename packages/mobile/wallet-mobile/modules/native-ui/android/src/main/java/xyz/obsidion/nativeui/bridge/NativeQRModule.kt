package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.qrcode.QRCodeView

/**
 * Kotlin port of ios/Bridge/QR/{NativeQRModule,NativeQRExpoView}.swift — the
 * "Share link to get paid" QR sheet bridge. Props / events / payload keys
 * match the iOS definition exactly (the sheet's dismiss fires `onBack`, a
 * scan from the embedded scanner fires `onScanResult` with `payload`).
 */
class QRViewModel {
  var visible by mutableStateOf(false)
  var payload by mutableStateOf("")
  var displayLabel by mutableStateOf<String?>(null)
}

class NativeQRExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = QRViewModel()

  private val onBack by EventDispatcher()
  private val onShare by EventDispatcher()
  private val onCopy by EventDispatcher()
  private val onScanResult by EventDispatcher()

  @Composable
  override fun Content() {
    QRCodeView(
      visible = viewModel.visible,
      payload = viewModel.payload,
      displayLabel = viewModel.displayLabel,
      onDismiss = { onBack(emptyMap()) },
      onShare = { onShare(emptyMap()) },
      onCopy = { onCopy(emptyMap()) },
      onScanResult = { payload -> onScanResult(mapOf("payload" to payload)) },
    )
  }
}

class NativeQRModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeQR")

    View(NativeQRExpoView::class) {
      Events(
        "onBack",
        "onShare",
        "onCopy",
        "onScanResult",
      )

      Prop("visible") { view: NativeQRExpoView, value: Boolean? ->
        view.viewModel.visible = value ?: false
      }
      Prop("payload") { view: NativeQRExpoView, value: String? ->
        view.viewModel.payload = value ?: ""
      }
      Prop("displayLabel") { view: NativeQRExpoView, value: String? ->
        view.viewModel.displayLabel = value
      }
    }
  }
}
