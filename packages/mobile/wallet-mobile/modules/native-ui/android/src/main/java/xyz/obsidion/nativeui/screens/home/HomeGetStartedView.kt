package xyz.obsidion.nativeui.screens.home

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import xyz.obsidion.nativeui.components.AuroraBackground
import xyz.obsidion.nativeui.components.HomeTransaction
import xyz.obsidion.nativeui.components.pullToRefresh
import xyz.obsidion.nativeui.theme.AppFonts
import xyz.obsidion.nativeui.theme.AppTheme
import xyz.obsidion.nativeui.theme.scaleClickable

/**
 * Kotlin port of ios/Screens/Home/HomeGetStartedView.swift — the Home screen
 * body hosted by the NativeHome bridge: aurora background, scrollable
 * balance / invite-deck / transactions stack, and the pinned [HomeTopBar].
 */
@Composable
fun HomeGetStartedView(
    userName: String,
    userHandle: String,
    balanceAmount: String = "$0.00",
    transactions: List<HomeTransaction> = emptyList(),
    pendingTransactions: List<HomeTransaction> = emptyList(),
    userHasFunded: Boolean = false,
    hasUnviewedStory: Boolean = true,
    hasUnreadNotifications: Boolean = false,
    balanceError: String? = null,
    showInviteCard: Boolean = true,
    /**
     * Live "balance fetch in flight" flag. Drives the shimmer overlay on
     * [HomeBalanceSection]'s amount text and gates the pull-to-refresh
     * re-fire (the iOS `isRefreshingProvider` closure indirection isn't
     * needed — Compose recomposition reads the latest value).
     */
    isLoading: Boolean = false,
    /** True before the cold-start balance fetch settles (blurred placeholder). */
    isInitialLoad: Boolean = false,
    // onScanTap / onSendTap are kept for bridge parity with iOS; the redesign
    // (frame 1) moved Scan/Send into the tab bar so the body never fires them.
    onScanTap: (() -> Unit)? = null,
    onNotificationTap: (() -> Unit)? = null,
    onAvatarTap: (() -> Unit)? = null,
    onDepositTap: (() -> Unit)? = null,
    onSendTap: (() -> Unit)? = null,
    onReceiveTap: (() -> Unit)? = null,
    onInviteTap: (() -> Unit)? = null,
    onInviteDismiss: (() -> Unit)? = null,
    onBalanceErrorClose: (() -> Unit)? = null,
    onBalanceErrorReport: (() -> Unit)? = null,
    onTransactionTap: ((String) -> Unit)? = null,
    onSeeAllTap: (() -> Unit)? = null,
    onRefresh: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    var activeTransactionTab by remember { mutableIntStateOf(0) }
    var balanceHidden by remember { mutableStateOf(false) }

    Box(modifier = modifier.fillMaxSize()) {
        AuroraBackground()

        Column(
            modifier = Modifier
                .fillMaxSize()
                // Pull-to-refresh: fires `onRefresh` once when the user drags
                // past the threshold while at rest. iOS renders its own spinner
                // overlay; here the balance shimmer (isLoading) carries the
                // "refresh in flight" signal.
                .pullToRefresh(
                    threshold = 80.dp,
                    isRefreshing = isLoading,
                    onRefresh = onRefresh,
                )
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp)
                .padding(top = 100.dp),
        ) {
            HomeBalanceSection(
                label = "Balance",
                amount = balanceAmount,
                isHidden = balanceHidden,
                isLoading = isLoading,
                isInitialLoad = isInitialLoad,
                onToggleVisibility = { balanceHidden = !balanceHidden },
                modifier = Modifier.padding(
                    top = 12.dp,
                    bottom = if (balanceError != null) 12.dp else 32.dp,
                ),
            )

            if (balanceError != null) {
                HomeBalanceErrorTab(
                    message = balanceError,
                    onClose = { onBalanceErrorClose?.invoke() },
                    onReport = { onBalanceErrorReport?.invoke() },
                    modifier = Modifier.padding(bottom = 24.dp),
                )
            }

            if (showInviteCard) {
                HomeInviteCard(
                    pages = listOf(
                        InvitePage(
                            message = "Invite friends and earn up to $50.",
                            ctaTitle = "Invite friends",
                        ),
                        InvitePage(
                            message = "Verify your identity to unlock higher limits.",
                            ctaTitle = "Verify now",
                        ),
                        InvitePage(
                            message = "Set up recovery to keep your account safe.",
                            ctaTitle = "Set up recovery",
                        ),
                    ),
                    onInviteTap = { onInviteTap?.invoke() },
                    onDismiss = { onInviteDismiss?.invoke() },
                    modifier = Modifier.padding(bottom = 32.dp),
                )
            }

            // Redesign (frame 1): the quick-action row is gone — Send / Receive
            // live in the tab bar now. Unfunded users get the "Get your first
            // funds in" card; funded users get the transactions list.
            if (userHasFunded) {
                HomeTransactionsCard(
                    tabs = listOf("Transactions", "Pending"),
                    activeTab = activeTransactionTab,
                    onActiveTabChange = { activeTransactionTab = it },
                    transactions = transactions,
                    pendingTransactions = pendingTransactions,
                    showDepositOverlay = false,
                    emptyTitle = "Deposit Funds",
                    emptyDescription = "Add funds to get started with private payments",
                    ctaTitle = "Deposit",
                    onCTATap = { onDepositTap?.invoke() },
                    onSeeAllTap = { onSeeAllTap?.invoke() },
                    onTransactionTap = { id -> onTransactionTap?.invoke(id) },
                )
            } else {
                HomeReceiveFundsCard(onReceive = { onReceiveTap?.invoke() })
            }

            Spacer(modifier = Modifier.height(140.dp))
        }

        HomeTopBar(
            userName = userName,
            userHandle = userHandle,
            hasUnviewedStory = hasUnviewedStory,
            hasUnreadNotifications = hasUnreadNotifications,
            onAvatarTap = { onAvatarTap?.invoke() },
            onNotificationTap = { onNotificationTap?.invoke() },
            onHistoryTap = { onSeeAllTap?.invoke() },
            modifier = Modifier.align(Alignment.TopCenter),
        )
    }
}

// MARK: - Receive-funds card (unfunded state)

/**
 * Unfunded-state Home card (Figma frame 7406:7618): wallet illustration,
 * "Get your first funds in" copy, and a gradient "Receive funds" button that
 * opens the Receive-options flow. Screen-local helper, colocated with the
 * screen per the SwiftUI convention.
 */
@Composable
private fun HomeReceiveFundsCard(onReceive: (() -> Unit)?) {
    Column(
        verticalArrangement = Arrangement.spacedBy(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White.copy(alpha = 0.03f))
            .padding(24.dp),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // TODO(asset: home-empty-deposit) — imageset is SVG-only, no PNG to
            // copy. Placeholder keeps the 54x40 layout slot until a vector
            // drawable lands.
            Box(
                modifier = Modifier
                    .size(width = 54.dp, height = 40.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(Color.White.copy(alpha = 0.08f)),
            )

            Column(
                verticalArrangement = Arrangement.spacedBy(4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                BasicText(
                    text = "Get your first funds in",
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = AppTheme.primaryText,
                    ),
                )
                BasicText(
                    text = "Receive funds from your MetaMask, Coinbase, or any other wallet.",
                    style = TextStyle(
                        fontFamily = AppFonts.sen,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Normal,
                        color = AppTheme.secondaryText,
                        textAlign = TextAlign.Center,
                    ),
                    modifier = Modifier.widthIn(max = 211.dp),
                )
            }
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(56.dp)
                .clip(CircleShape)
                .background(AppTheme.purpleCyanGradient)
                .scaleClickable(onClick = { onReceive?.invoke() }),
            contentAlignment = Alignment.Center,
        ) {
            BasicText(
                text = "Receive funds",
                style = TextStyle(
                    fontFamily = AppFonts.sen,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                ),
            )
        }
    }
}
