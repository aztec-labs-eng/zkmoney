package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.components.TabBarShell
import xyz.obsidion.nativeui.components.TabBarViewModel
import xyz.obsidion.nativeui.components.TabConfig

/**
 * Kotlin port of ios/Bridge/TabBar/{NativeTabBarModule,NativeTabBarExpoView}.swift.
 * The shell + content view + view model already live in components/ —
 * this file is only the Expo bridge around them.
 */
class NativeTabBarExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = TabBarViewModel()

  private val onTabPress by EventDispatcher()

  @Composable
  override fun Content() {
    TabBarShell(
      viewModel = viewModel,
      onTabPress = { tab -> onTabPress(mapOf("tab" to tab)) },
    )
  }
}

class NativeTabBarModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeTabBar")

    View(NativeTabBarExpoView::class) {
      Events("onTabPress")

      // iOS guards nil and keeps the previous value — mirror that here.
      Prop("activeTab") { view: NativeTabBarExpoView, activeTab: String? ->
        if (activeTab != null) {
          view.viewModel.activeTab = activeTab
        }
      }

      Prop("tabs") { view: NativeTabBarExpoView, tabs: List<Map<String, Any?>>? ->
        if (tabs != null) {
          val decoded = tabs.mapNotNull { dict ->
            val name = dict["name"] as? String ?: return@mapNotNull null
            val label = dict["label"] as? String ?: return@mapNotNull null
            val icon = dict["icon"] as? String ?: return@mapNotNull null
            TabConfig(name = name, label = label, icon = icon)
          }
          view.viewModel.tabs.clear()
          view.viewModel.tabs.addAll(decoded)
        }
      }

      Prop("isHidden") { view: NativeTabBarExpoView, isHidden: Boolean? ->
        view.viewModel.isHidden = isHidden ?: false
      }
    }
  }
}
