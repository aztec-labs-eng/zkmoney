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

    var onScanTap: (() -> Void)?
    var onNotificationTap: (() -> Void)?
    var onAvatarTap: (() -> Void)?
    var onDepositTap: (() -> Void)?
    var onSendTap: (() -> Void)?
    var onReceiveTap: (() -> Void)?
    var onMoreTap: (() -> Void)?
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
                        label: "Available Balance",
                        amount: balanceAmount,
                        isHidden: balanceHidden,
                        isLoading: isLoading,
                        isInitialLoad: isInitialLoad,
                        onToggleVisibility: { balanceHidden.toggle() }
                    )
                    .padding(.top, 12)
                    .padding(.bottom, balanceError != nil ? 12 : (userHasFunded ? 24 : 12))

                    if let balanceError {
                        HomeBalanceErrorTab(
                            message: balanceError,
                            onClose: { onBalanceErrorClose?() },
                            onReport: { onBalanceErrorReport?() }
                        )
                        .padding(.bottom, 24)
                    }

                    if userHasFunded {
                        HomeQuickActionsRow(actions: [
                            HomeQuickAction(title: "Deposit", assetName: "action-deposit", action: { onDepositTap?() }),
                            HomeQuickAction(title: "Send", assetName: "action-send", action: { onSendTap?() }),
                            HomeQuickAction(title: "Receive", assetName: "action-receive", action: { onReceiveTap?() }),
                            HomeQuickAction(title: "More", assetName: "action-more", action: { onMoreTap?() }),
                        ])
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

                    HomeTransactionsCard(
                        tabs: ["Transactions", "Pending"],
                        activeTab: $activeTransactionTab,
                        transactions: transactions,
                        pendingTransactions: pendingTransactions,
                        showDepositOverlay: !userHasFunded,
                        emptyTitle: "Deposit Funds",
                        emptyDescription: "Add funds to get started with private payments",
                        ctaTitle: "Deposit",
                        onCTATap: { onDepositTap?() },
                        onSeeAllTap: { onSeeAllTap?() },
                        onTransactionTap: { id in onTransactionTap?(id) }
                    )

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
                onScanTap: { onScanTap?() },
                onNotificationTap: { onNotificationTap?() }
            )
        }
        .colorScheme(.dark)
        .disableScrollViewTouchDelay()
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
        TabConfig(name: "activity", label: "Activity", icon: "clock.fill"),
        TabConfig(name: "payments", label: "Payments", icon: "arrow.up.arrow.down"),
        TabConfig(name: "profile", label: "Profile", icon: "person.crop.circle.fill"),
    ]
    return vm
}

#Preview("Empty") {
    ZStack(alignment: .bottom) {
        HomeGetStartedView(
            userName: "Honk",
            userHandle: "@honktheg00se",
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
            onMoreTap: { print("more") },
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
            userName: "Honk",
            userHandle: "@honktheg00se",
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
            onScanTap: { print("scan") },
            onNotificationTap: { print("notification") },
            onAvatarTap: { print("avatar") },
            onDepositTap: { print("deposit") },
            onSendTap: { print("send") },
            onReceiveTap: { print("receive") },
            onMoreTap: { print("more") },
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
            userName: "Honk",
            userHandle: "@honktheg00se",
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
            onMoreTap: { print("more") },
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
