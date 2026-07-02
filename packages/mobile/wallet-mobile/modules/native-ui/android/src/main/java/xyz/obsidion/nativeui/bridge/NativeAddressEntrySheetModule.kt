package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.payments.addressentrysheet.AddressEntrySheetViewModel
import xyz.obsidion.nativeui.screens.payments.addressentrysheet.AddressEntrySheetWrapperView

/**
 * Kotlin port of ios/Bridge/Payments/AddressEntrySheet/{NativeAddressEntrySheetModule,
 * NativeAddressEntrySheetExpoView}.swift — the "Withdraw to L1" address + alias
 * bottom sheet. Props / events / payload keys match the iOS definition exactly.
 */
class NativeAddressEntrySheetExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = AddressEntrySheetViewModel()

  private val onDismiss by EventDispatcher()
  private val onSubmit by EventDispatcher()

  @Composable
  override fun Content() {
    AddressEntrySheetWrapperView(
      viewModel = viewModel,
      onDismiss = { onDismiss(emptyMap()) },
      onSubmit = { address, alias ->
        onSubmit(
          mapOf(
            "address" to address,
            "alias" to alias,
          ),
        )
      },
    )
  }
}

class NativeAddressEntrySheetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeAddressEntrySheet")

    View(NativeAddressEntrySheetExpoView::class) {
      Events("onDismiss", "onSubmit")

      Prop("visible") { view: NativeAddressEntrySheetExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("title") { view: NativeAddressEntrySheetExpoView, title: String? ->
        view.viewModel.title = title ?: "Withdraw to L1"
      }

      Prop("subtitle") { view: NativeAddressEntrySheetExpoView, subtitle: String? ->
        view.viewModel.subtitle = subtitle ?: ""
      }

      Prop("initialAddress") { view: NativeAddressEntrySheetExpoView, initialAddress: String? ->
        view.viewModel.address = initialAddress ?: ""
      }

      Prop("initialAlias") { view: NativeAddressEntrySheetExpoView, initialAlias: String? ->
        view.viewModel.alias = initialAlias ?: ""
      }
    }
  }
}
