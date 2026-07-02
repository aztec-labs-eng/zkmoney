package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.payments.claimpaylink.ClaimPaylinkContentView
import xyz.obsidion.nativeui.screens.payments.claimpaylink.ClaimPaylinkViewModel

/**
 * Kotlin port of ios/Bridge/Payments/ClaimPaylink/
 * {NativeClaimPaylinkModule,NativeClaimPaylinkExpoView}.swift — the paylink
 * claim bridge. Props / events / payload keys match the iOS definition
 * exactly.
 */
class NativeClaimPaylinkExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = ClaimPaylinkViewModel()

  private val onBack by EventDispatcher()
  private val onUrlPasted by EventDispatcher()
  private val onClaimDirect by EventDispatcher()
  private val onClaimCached by EventDispatcher()
  private val onClaimWithApple by EventDispatcher()
  private val onClaimWithGoogle by EventDispatcher()
  private val onCancelClaim by EventDispatcher()
  private val onDone by EventDispatcher()
  private val onRetry by EventDispatcher()

  @Composable
  override fun Content() {
    ClaimPaylinkContentView(
      viewModel = viewModel,
      onBack = { onBack(emptyMap()) },
      onUrlPasted = { url -> onUrlPasted(mapOf("url" to url)) },
      onClaimDirect = { onClaimDirect(emptyMap()) },
      onClaimCached = { onClaimCached(emptyMap()) },
      onClaimWithApple = { onClaimWithApple(emptyMap()) },
      onClaimWithGoogle = { onClaimWithGoogle(emptyMap()) },
      onCancelClaim = { onCancelClaim(emptyMap()) },
      onDone = { onDone(emptyMap()) },
      onRetry = { onRetry(emptyMap()) },
    )
  }
}

class NativeClaimPaylinkModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeClaimPaylink")

    View(NativeClaimPaylinkExpoView::class) {
      Events(
        "onBack",
        "onUrlPasted",
        "onClaimDirect",
        "onClaimCached",
        "onClaimWithApple",
        "onClaimWithGoogle",
        "onCancelClaim",
        "onDone",
        "onRetry",
      )

      Prop("visible") { view: NativeClaimPaylinkExpoView, visible: Boolean? ->
        view.viewModel.visible = visible ?: false
      }

      Prop("step") { view: NativeClaimPaylinkExpoView, step: String? ->
        view.viewModel.step = step ?: "input"
      }

      Prop("parsedAmount") { view: NativeClaimPaylinkExpoView, amount: String? ->
        view.viewModel.parsedAmount = amount ?: ""
      }

      Prop("parsedType") { view: NativeClaimPaylinkExpoView, type: String? ->
        view.viewModel.parsedType = type ?: ""
      }

      Prop("provingStage") { view: NativeClaimPaylinkExpoView, stage: String? ->
        view.viewModel.provingStage = stage ?: ""
      }

      Prop("provingElapsed") { view: NativeClaimPaylinkExpoView, elapsed: Int? ->
        view.viewModel.provingElapsed = elapsed ?: 0
      }

      Prop("signing") { view: NativeClaimPaylinkExpoView, signing: Boolean? ->
        view.viewModel.signing = signing ?: false
      }

      Prop("errorMessage") { view: NativeClaimPaylinkExpoView, errorMessage: String? ->
        view.viewModel.errorMessage = errorMessage ?: ""
      }

      Prop("hasCachedProof") { view: NativeClaimPaylinkExpoView, hasCachedProof: Boolean? ->
        view.viewModel.hasCachedProof = hasCachedProof ?: false
      }

      Prop("cachedEmail") { view: NativeClaimPaylinkExpoView, cachedEmail: String? ->
        view.viewModel.cachedEmail = cachedEmail ?: ""
      }

      Prop("counterparty") { view: NativeClaimPaylinkExpoView, counterparty: String? ->
        view.viewModel.counterparty = counterparty ?: ""
      }
    }
  }
}
