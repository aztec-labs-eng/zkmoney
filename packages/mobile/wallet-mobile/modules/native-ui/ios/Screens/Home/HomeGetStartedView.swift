import SwiftUI

struct HomeGetStartedView: View {
    let userName: String
    let userHandle: String
    var balanceAmount: String = "$0.00"
    var transactions: [HomeTransaction] = []
    var pendingTransactions: [HomeTransaction] = []
    var userHasFunded: Bool = false
    var hasUnviewedStory: Bool = true
    var hasUnreadNotifications: Bool = false
    var balanceError: String? = nil
    var showInviteCard: Bool = true
    /// Live "balance fetch in flight" flag. Drives the shimmer overlay
    /// on `HomeBalanceSection`'s amount text. Distinct from
    /// `isRefreshingProvider` (a closure read by `PullToRefreshAnchor`)
    /// because the shimmer is in the SwiftUI body and re-renders on
    /// every value change.
    var isLoading: Bool = false
    /// True before the cold-start balance fetch settles. Tells
    /// `HomeBalanceSection` to render a blurred fixed-size placeholder
    /// instead of the (still-misleading "$0.00") amount.
    var isInitialLoad: Bool = false
    /// True only while the pull-to-refresh handler runs (unlike `isLoading`,
    /// which also covers cold-start and background loads). Shows the spinner
    /// overlay below the top bar, mirroring Activity.
    var isPullRefreshing: Bool = false
    var latestRequest: HomeRequestCardModel? = nil
    var onRequestCardAction: ((String, String) -> Void)? = nil
    /// Raw `migrationBanner` prop value; empty/unknown hides the card.
    var migrationBanner: String = ""
    var onMigrationBannerTap: (() -> Void)? = nil

    var onScanTap: (() -> Void)?
    var onNotificationTap: (() -> Void)?
    var onAvatarTap: (() -> Void)?
    var onDepositTap: (() -> Void)?
    var onSendTap: (() -> Void)?
    var onReceiveTap: (() -> Void)?
    var onInviteTap: (() -> Void)?
    var onInviteDismiss: (() -> Void)?
    var onBalanceErrorClose: (() -> Void)?
    var onBalanceErrorReport: (() -> Void)?
    var onTransactionTap: ((String) -> Void)?
    var onSeeAllTap: (() -> Void)?
    var onRefresh: (() -> Void)?
    /// Closure provider for the live `isRefreshing` flag. Passed as a
    /// closure (not a `Bool`) so `PullToRefreshBridge`'s state sync reads
    /// the latest value on every update — capturing a `Bool` here would
    /// freeze the initial value and the spinner would never dismiss.
    var isRefreshingProvider: (() -> Bool)?

    @State private var activeTransactionTab: Int = 0
    @State private var balanceHidden: Bool = false

    var body: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                // Pull-to-refresh anchor: bubbles its own scroll-space
                // minY through a preference key. When the user drags
                // past the threshold the anchor fires `onRefresh`. The
                // spinner is rendered separately as an overlay below
                // (positioned to clear `HomeTopBar`) rather than letting
                // UIRefreshControl place it at the scroll edge where
                // the top bar would cover it.
                if onRefresh != nil || isRefreshingProvider != nil {
                    PullToRefreshAnchor(
                        threshold: 80,
                        coordinateSpace: "homeScroll",
                        isRefreshing: isRefreshingProvider?() ?? false,
                        onRefresh: onRefresh
                    )
                }

                VStack(spacing: 0) {
                    HomeBalanceSection(
                        label: "Balance",
                        amount: balanceAmount,
                        isHidden: balanceHidden,
                        isLoading: isLoading,
                        isInitialLoad: isInitialLoad,
                        onToggleVisibility: { balanceHidden.toggle() }
                    )
                    .padding(.top, 12)
                    .padding(.bottom, balanceError != nil ? 12 : 32)

                    if let balanceError {
                        HomeBalanceErrorTab(
                            message: balanceError,
                            onClose: { onBalanceErrorClose?() },
                            onReport: { onBalanceErrorReport?() }
                        )
                        .padding(.bottom, 24)
                    }

                    if let migrationVariant = MigrationBannerVariant(rawValue: migrationBanner) {
                        MigrationBannerCard(
                            variant: migrationVariant,
                            onTap: { onMigrationBannerTap?() }
                        )
                        .padding(.bottom, 32)
                    }

                    if showInviteCard {
                        HomeInviteCard(
                            pages: [
                                InvitePage(message: "Invite friends and earn up to $50.", ctaTitle: "Invite friends"),
                                InvitePage(message: "Verify your identity to unlock higher limits.", ctaTitle: "Verify now"),
                                InvitePage(message: "Set up recovery to keep your account safe.", ctaTitle: "Set up recovery"),
                            ],
                            onInviteTap: { _ in onInviteTap?() },
                            onDismiss: { onInviteDismiss?() }
                        )
                        .padding(.bottom, 32)
                    }

                    // Redesign (frame 1): the quick-action row is gone — Send /
                    // Receive live in the tab bar now. Unfunded users get the
                    // "Get your first funds in" card; funded users get the
                    // transactions list.
                    // TODO(receive-flow cleanup): the funded card's Deposit-CTA
                    // args (onCTATap/ctaTitle/emptyTitle/emptyDescription) are dead
                    // since showDepositOverlay is false, and a funded user with no
                    // local history currently sees a blank list. Wire the dedicated
                    // empty-state design (Figma 7406-7618) and drop the dead
                    // onDepositTap chain in the cleanup pass.
                    if let latestRequest {
                        HomeRequestCard(
                            model: latestRequest,
                            onDecline: { onRequestCardAction?(latestRequest.id, "decline") },
                            onSend: { onRequestCardAction?(latestRequest.id, "send") }
                        )
                        .padding(.bottom, 32)
                    }

                    if userHasFunded {
                        HomeTransactionsCard(
                            tabs: ["Transactions", "Pending"],
                            activeTab: $activeTransactionTab,
                            transactions: transactions,
                            pendingTransactions: pendingTransactions,
                            showDepositOverlay: false,
                            emptyTitle: "Deposit Funds",
                            emptyDescription: "Add funds to get started with private payments",
                            ctaTitle: "Deposit",
                            onCTATap: { onDepositTap?() },
                            onSeeAllTap: { onSeeAllTap?() },
                            onTransactionTap: { id in onTransactionTap?(id) }
                        )
                    } else {
                        HomeReceiveFundsCard(onReceive: { onReceiveTap?() })
                    }

                    Color.clear.frame(height: 140)
                }
                .padding(.horizontal, 24)
                .padding(.top, 100)
            }
            // Named coordinate space lets `PullToRefreshAnchor` measure
            // its own minY relative to the scroll view's resting top.
            .coordinateSpace(name: "homeScroll")

            HomeTopBar(
                userName: userName,
                userHandle: userHandle,
                hasUnviewedStory: hasUnviewedStory,
                hasUnreadNotifications: hasUnreadNotifications,
                onAvatarTap: { onAvatarTap?() },
                onNotificationTap: { onNotificationTap?() },
                onHistoryTap: { onSeeAllTap?() }
            )

            // Spinner sits below the top bar — an edge-anchored
            // UIRefreshControl would be covered by it (mirrors Activity).
            if isPullRefreshing {
                ProgressView()
                    .progressViewStyle(CircularProgressViewStyle(tint: .white))
                    .padding(.top, 84)
                    .transition(.opacity)
            }
        }
        .colorScheme(.dark)
        .disableScrollViewTouchDelay()
    }
}

// MARK: - Receive-funds card (unfunded state)

/// Unfunded-state Home card (Figma frame 7406:7618): wallet illustration,
/// "Get your first funds in" copy, and a gradient "Receive funds" button that
/// opens the Receive-options flow. Replaces the old quick-action row + deposit
/// empty-state for users who haven't funded yet. Screen-local helper, colocated
/// with the ContentView per the SwiftUI screen convention.
private struct HomeReceiveFundsCard: View {
    var onReceive: (() -> Void)?

    var body: some View {
        VStack(spacing: 24) {
            VStack(spacing: 8) {
                Image("home-empty-deposit", bundle: NativeUIBundle.bundle)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: 54, height: 40)

                VStack(spacing: 4) {
                    Text("Get your first funds in")
                        .font(.scaledSen(16, weight: .semibold, relativeTo: .headline))
                        .foregroundColor(AppTheme.primaryText)
                    Text("Receive funds from your MetaMask, Coinbase, or any other wallet.")
                        .font(.scaledSen(12, weight: .regular, relativeTo: .caption))
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 211)
                }
            }

            Button(action: { onReceive?() }) {
                Text("Receive funds")
                    .font(.scaledSen(18, weight: .semibold, relativeTo: .headline))
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 56)
                    .background(AppTheme.purpleCyanGradient)
                    .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())
            .accessibilityIdentifier("home-receive-funds-cta")
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.03))
        )
        .shadow(color: Color.black.opacity(0.05), radius: 11.2, x: 0, y: 0)
    }
}

// MARK: - Preview

/// Standard 4-tab layout used in production. Used in the previews below
/// so the screens are rendered with the same `TabBarShell` overlay that
/// the React side adds at runtime.
private func previewTabBarViewModel(activeTab: String) -> TabBarViewModel {
    let vm = TabBarViewModel()
    vm.activeTab = activeTab
    vm.tabs = [
        TabConfig(name: "index", label: "Home", icon: "house.fill"),
        TabConfig(name: "send", label: "Send", icon: "paperplane.fill"),
        TabConfig(name: "receive", label: "Receive", icon: "arrow.down"),
    ]
    return vm
}

#Preview("Empty") {
    ZStack(alignment: .bottom) {
        HomeGetStartedView(
            userName: "honktheg00se",
            userHandle: "@honktheg00se.zk.money",
            balanceAmount: "$0.00",
            transactions: [],
            pendingTransactions: [],
            userHasFunded: false,
            hasUnviewedStory: true,
            hasUnreadNotifications: false,
            balanceError: nil,
            showInviteCard: true,
            onScanTap: { print("scan") },
            onNotificationTap: { print("notification") },
            onAvatarTap: { print("avatar") },
            onDepositTap: { print("deposit") },
            onSendTap: { print("send") },
            onReceiveTap: { print("receive") },
            onInviteTap: { print("invite") },
            onInviteDismiss: { print("invite_dismiss") },
            onBalanceErrorClose: { print("balance_error_close") },
            onBalanceErrorReport: { print("balance_error_report") },
            onTransactionTap: { id in print("transaction_tap \(id)") },
            onSeeAllTap: { print("see_all") }
        )

        TabBarShell(viewModel: previewTabBarViewModel(activeTab: "index"))
            .frame(height: 100)
    }
}

#Preview("Funded") {
    ZStack(alignment: .bottom) {
        HomeGetStartedView(
            userName: "honktheg00se",
            userHandle: "@honktheg00se.zk.money",
            balanceAmount: "$1,234.56",
            transactions: [
                HomeTransaction(
                    id: "tx-1",
                    counterparty: "Alice",
                    timestamp: Date().addingTimeInterval(-3600),
                    amount: "+$120.00",
                    kind: .received,
                    avatar: .brandGradient
                ),
                HomeTransaction(
                    id: "tx-2",
                    counterparty: "Bob",
                    timestamp: Date().addingTimeInterval(-7200),
                    amount: "-$45.00",
                    kind: .sent,
                    avatar: .brandGradient
                ),
            ],
            pendingTransactions: [],
            userHasFunded: true,
            hasUnviewedStory: false,
            hasUnreadNotifications: true,
            showInviteCard: false,
            migrationBanner: "upgrade-available",
            onMigrationBannerTap: { print("migration_banner") },
            onScanTap: { print("scan") },
            onNotificationTap: { print("notification") },
            onAvatarTap: { print("avatar") },
            onDepositTap: { print("deposit") },
            onSendTap: { print("send") },
            onReceiveTap: { print("receive") },
            onTransactionTap: { id in print("transaction_tap \(id)") },
            onSeeAllTap: { print("see_all") }
        )

        TabBarShell(viewModel: previewTabBarViewModel(activeTab: "index"))
            .frame(height: 100)
    }
}

#Preview("Cold start") {
    ZStack(alignment: .bottom) {
        HomeGetStartedView(
            userName: "honktheg00se",
            userHandle: "@honktheg00se.zk.money",
            balanceAmount: "$0.00",
            transactions: [],
            pendingTransactions: [],
            userHasFunded: false,
            hasUnviewedStory: true,
            hasUnreadNotifications: false,
            balanceError: nil,
            showInviteCard: true,
            isLoading: true,
            isInitialLoad: true,
            onScanTap: { print("scan") },
            onNotificationTap: { print("notification") },
            onAvatarTap: { print("avatar") },
            onDepositTap: { print("deposit") },
            onSendTap: { print("send") },
            onReceiveTap: { print("receive") },
            onInviteTap: { print("invite") },
            onInviteDismiss: { print("invite_dismiss") },
            onBalanceErrorClose: { print("balance_error_close") },
            onBalanceErrorReport: { print("balance_error_report") },
            onTransactionTap: { id in print("transaction_tap \(id)") },
            onSeeAllTap: { print("see_all") }
        )

        TabBarShell(viewModel: previewTabBarViewModel(activeTab: "index"))
            .frame(height: 100)
    }
}
