package xyz.obsidion.nativeui.bridge

import android.content.Context
import android.view.View
import android.widget.LinearLayout
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * Base class for all native-ui Android views: hosts a ComposeView filling the
 * ExpoView, mirroring the UIHostingController embedding used by the iOS
 * *ExpoView.swift bridges. Subclasses hold their ViewModel and EventDispatchers
 * and provide the screen composable via [Content].
 */
abstract class ComposeExpoView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext) {

  init {
    val composeView = ComposeView(context).apply {
      setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnViewTreeLifecycleDestroyed)
      // Must be receiver-qualified: inside `apply` a bare Content() resolves to
      // ComposeView's own protected Content composable, which invokes the
      // setContent lambda again — infinite recursion and a StackOverflowError.
      setContent { this@ComposeExpoView.Content() }
    }
    addView(
      composeView,
      LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.MATCH_PARENT,
      ),
    )
  }

  // React Native's Fabric mounting layer measures views BEFORE attaching them
  // to the window. ComposeView.onMeasure creates its composition, which needs
  // the window recomposer and throws "Cannot locate windowRecomposer" when the
  // view is detached. Yoga owns our layout anyway, so pre-attach we answer the
  // measure spec directly without touching the Compose child, then remeasure
  // once attached.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    if (!isAttachedToWindow) {
      setMeasuredDimension(
        View.getDefaultSize(suggestedMinimumWidth, widthMeasureSpec),
        View.getDefaultSize(suggestedMinimumHeight, heightMeasureSpec),
      )
      return
    }
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
  }

  // Fabric assigns this view its frame straight from Yoga and swallows
  // requestLayout from native children, so the ComposeView measured while
  // detached (0x0) would never be laid out again. Whenever we have a frame
  // and a window, measure + lay out the Compose child to fill it explicitly.
  private fun layoutComposeChild() {
    if (!isAttachedToWindow || width == 0 || height == 0) return
    val child = getChildAt(0) ?: return
    child.measure(
      MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
    )
    child.layout(0, 0, width, height)
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    super.onLayout(changed, l, t, r, b)
    layoutComposeChild()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    post { layoutComposeChild() }
  }

  @Composable
  abstract fun Content()
}
