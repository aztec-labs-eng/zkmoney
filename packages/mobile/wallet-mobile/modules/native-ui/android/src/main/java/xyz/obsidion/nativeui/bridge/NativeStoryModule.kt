package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.storyonboarding.StoryReelView
import xyz.obsidion.nativeui.screens.storyonboarding.StorySlide
import xyz.obsidion.nativeui.screens.storyonboarding.StoryViewModel

/**
 * Kotlin port of ios/Bridge/Story/{NativeStoryModule,NativeStoryExpoView}.swift.
 */
class NativeStoryExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = StoryViewModel()

  private val onExit by EventDispatcher()
  private val onComplete by EventDispatcher()

  @Composable
  override fun Content() {
    StoryReelView(
      slides = StorySlide.onboardingReel,
      isActive = viewModel.isActive,
      onExit = { onExit(emptyMap()) },
      onComplete = { onComplete(emptyMap()) },
    )
  }
}

class NativeStoryModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeStory")

    View(NativeStoryExpoView::class) {
      Events(
        "onExit",
        "onComplete",
      )

      Prop("isActive") { view: NativeStoryExpoView, value: Boolean? ->
        view.viewModel.isActive = value ?: false
      }
    }
  }
}
