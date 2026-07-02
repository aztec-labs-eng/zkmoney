package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.qrcode.QRScannerView

/**
 * Kotlin port of ios/Bridge/QRScanner/{NativeQRScannerModule,
 * NativeQRScannerExpoView}.swift — the full-screen QR scanner bridge.
 * No props; events / payload keys match the iOS definition exactly.
 */
class NativeQRScannerExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  private val onClose by EventDispatcher()
  private val onScanResult by EventDispatcher()

  @Composable
  override fun Content() {
    QRScannerView(
      onClose = { onClose(emptyMap()) },
      onScanResult = { payload -> onScanResult(mapOf("payload" to payload)) },
    )
  }
}

class NativeQRScannerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeQRScanner")

    View(NativeQRScannerExpoView::class) {
      Events(
        "onClose",
        "onScanResult",
      )
    }
  }
}
