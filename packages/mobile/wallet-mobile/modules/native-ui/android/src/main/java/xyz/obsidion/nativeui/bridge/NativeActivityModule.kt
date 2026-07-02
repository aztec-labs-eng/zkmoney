package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.activity.ActivityFilter
import xyz.obsidion.nativeui.screens.activity.ActivityView
import xyz.obsidion.nativeui.screens.activity.ActivityViewModel

/**
 * Kotlin port of ios/Bridge/Activity/{NativeActivityModule,NativeActivityExpoView}.swift —
 * the Activity tab bridge. Props / events / payload keys match the iOS
 * definition exactly.
 */
class NativeActivityExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ActivityViewModel()

  private val onBack by EventDispatcher()
  private val onFilterChange by EventDispatcher()
  private val onTransactionTap by EventDispatcher()

  // Declared for parity with iOS; never fired there either — the recovery
  // card isn't wired through the bridge yet (`recovery` is always nil/null).
  private val onRecoveryTap by EventDispatcher()

  @Composable
  override fun Content() {
    ActivityView(
      transactions = viewModel.transactions,
      recovery = null,
      activeFilter = viewModel.activeFilter,
      onActiveFilterChange = { filter ->
        viewModel.activeFilter = filter
        // iOS sends NSNull for a cleared filter; the Kotlin dispatcher's map
        // is non-nullable, so a cleared filter sends an empty map and the JS
        // side reads the absent key as null.
        onFilterChange(if (filter != null) mapOf("filter" to filter.rawValue) else emptyMap())
      },
      onBack = { onBack(emptyMap()) },
      onFilterTap = {},
      onTransactionTap = { id -> onTransactionTap(mapOf("id" to id)) },
    )
  }
}

class NativeActivityModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeActivity")

    View(NativeActivityExpoView::class) {
      Events(
        "onBack",
        "onFilterChange",
        "onTransactionTap",
        "onRecoveryTap",
      )

      Prop("transactions") { view: NativeActivityExpoView, json: String? ->
        view.viewModel.transactions = NativeHomeTransactionMapper.decode(json)
      }

      Prop("activeFilter") { view: NativeActivityExpoView, value: String? ->
        view.viewModel.activeFilter = value?.let { ActivityFilter.fromRaw(it) }
      }
    }
  }
}
