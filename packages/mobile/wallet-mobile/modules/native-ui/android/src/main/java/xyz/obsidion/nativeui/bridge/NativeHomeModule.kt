package xyz.obsidion.nativeui.bridge

import android.content.Context
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import xyz.obsidion.nativeui.screens.home.HomeGetStartedView
import xyz.obsidion.nativeui.screens.home.HomeViewModel

/**
 * Kotlin port of ios/Bridge/Home/{NativeHomeModule,NativeHomeExpoView}.swift.
 */
class NativeHomeExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = HomeViewModel()

  private val onScanTap by EventDispatcher()
  private val onNotificationTap by EventDispatcher()
  private val onAvatarTap by EventDispatcher()
  private val onDepositTap by EventDispatcher()
  private val onSendTap by EventDispatcher()
  private val onReceiveTap by EventDispatcher()
  private val onInviteTap by EventDispatcher()
  private val onInviteDismiss by EventDispatcher()
  private val onBalanceErrorClose by EventDispatcher()
  private val onBalanceErrorReport by EventDispatcher()
  private val onTransactionTap by EventDispatcher()
  private val onSeeAllTap by EventDispatcher()
  private val onRefresh by EventDispatcher()

  @Composable
  override fun Content() {
    HomeGetStartedView(
      userName = viewModel.userName,
      userHandle = viewModel.userHandle,
      balanceAmount = viewModel.balanceAmount,
      transactions = viewModel.transactions,
      pendingTransactions = viewModel.pendingTransactions,
      userHasFunded = viewModel.userHasFunded,
      hasUnviewedStory = viewModel.hasUnviewedStory,
      hasUnreadNotifications = viewModel.hasUnreadNotifications,
      balanceError = viewModel.balanceError,
      showInviteCard = viewModel.showInviteCard,
      isLoading = viewModel.isRefreshing,
      isInitialLoad = viewModel.isInitialLoad,
      onScanTap = { onScanTap(emptyMap()) },
      onNotificationTap = { onNotificationTap(emptyMap()) },
      onAvatarTap = { onAvatarTap(emptyMap()) },
      onDepositTap = { onDepositTap(emptyMap()) },
      onSendTap = { onSendTap(emptyMap()) },
      onReceiveTap = { onReceiveTap(emptyMap()) },
      onInviteTap = { onInviteTap(emptyMap()) },
      onInviteDismiss = { onInviteDismiss(emptyMap()) },
      onBalanceErrorClose = { onBalanceErrorClose(emptyMap()) },
      onBalanceErrorReport = { onBalanceErrorReport(emptyMap()) },
      onTransactionTap = { id -> onTransactionTap(mapOf("id" to id)) },
      onSeeAllTap = { onSeeAllTap(emptyMap()) },
      onRefresh = { onRefresh(emptyMap()) },
    )
  }
}

class NativeHomeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeHome")

    View(NativeHomeExpoView::class) {
      Events(
        "onScanTap",
        "onNotificationTap",
        "onAvatarTap",
        "onDepositTap",
        "onSendTap",
        "onReceiveTap",
        "onInviteTap",
        "onInviteDismiss",
        "onBalanceErrorClose",
        "onBalanceErrorReport",
        "onTransactionTap",
        "onSeeAllTap",
        "onRefresh",
      )

      Prop("userName") { view: NativeHomeExpoView, value: String? ->
        view.viewModel.userName = value ?: ""
      }

      Prop("userHandle") { view: NativeHomeExpoView, value: String? ->
        view.viewModel.userHandle = value ?: ""
      }

      Prop("balanceAmount") { view: NativeHomeExpoView, value: String? ->
        view.viewModel.balanceAmount = value ?: "$0.00"
      }

      Prop("userHasFunded") { view: NativeHomeExpoView, value: Boolean? ->
        view.viewModel.userHasFunded = value ?: false
      }

      Prop("hasUnviewedStory") { view: NativeHomeExpoView, value: Boolean? ->
        view.viewModel.hasUnviewedStory = value ?: false
      }

      Prop("hasUnreadNotifications") { view: NativeHomeExpoView, value: Boolean? ->
        view.viewModel.hasUnreadNotifications = value ?: false
      }

      Prop("showInviteCard") { view: NativeHomeExpoView, value: Boolean? ->
        view.viewModel.showInviteCard = value ?: true
      }

      Prop("balanceError") { view: NativeHomeExpoView, value: String? ->
        view.viewModel.balanceError = value
      }

      Prop("transactions") { view: NativeHomeExpoView, json: String? ->
        view.viewModel.transactions = NativeHomeTransactionMapper.decode(json)
      }

      Prop("pendingTransactions") { view: NativeHomeExpoView, json: String? ->
        view.viewModel.pendingTransactions = NativeHomeTransactionMapper.decode(json)
      }

      Prop("isRefreshing") { view: NativeHomeExpoView, value: Boolean? ->
        view.viewModel.isRefreshing = value ?: false
      }

      Prop("isInitialLoad") { view: NativeHomeExpoView, value: Boolean? ->
        view.viewModel.isInitialLoad = value ?: false
      }
    }
  }
}
