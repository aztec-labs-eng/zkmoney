import ExpoModulesCore
import SwiftUI

final class HomeViewModel: ObservableObject {
    @Published var userName: String = ""
    @Published var userHandle: String = ""
    @Published var balanceAmount: String = "$0.00"
    @Published var userHasFunded: Bool = false
    @Published var hasUnviewedStory: Bool = false
    @Published var hasUnreadNotifications: Bool = false
    /// Tag registration progress: "none" | "pending" | "escalated" | "failed".
    @Published var registrationState: String = "none"
    @Published var showInviteCard: Bool = true
    @Published var balanceError: String? = nil
    @Published var transactions: [HomeTransaction] = []
    @Published var pendingTransactions: [HomeTransaction] = []
    /// Driven by the RN side via the `isRefreshing` prop. The
    /// `PullToRefreshBridge` on the home scroll view reads this flag on
    /// every state sync to know whether to keep the `UIRefreshControl`
    /// spinner visible.
    @Published var isRefreshing: Bool = false
    /// Pull-to-refresh handler in flight (pull only — no cold-start or
    /// background loads). Shows the spinner overlay below the top bar.
    @Published var isPullRefreshing: Bool = false
    /// Driven by the RN side via the `isInitialLoad` prop. True only
    /// until the cold-start balance fetch settles; tells
    /// `HomeBalanceSection` to render a blurred placeholder instead of
    /// the (still-unknown) actual amount.
    @Published var isInitialLoad: Bool = false
    @Published var latestRequest: HomeRequestCardModel? = nil
}

struct NativeHomeContentView: View {
    @ObservedObject var viewModel: HomeViewModel
    var onScanTap: () -> Void
    var onNotificationTap: () -> Void
    var onAvatarTap: () -> Void
    var onDepositTap: () -> Void
    var onSendTap: () -> Void
    var onReceiveTap: () -> Void
    var onInviteTap: () -> Void
    var onInviteDismiss: () -> Void
    var onBalanceErrorClose: () -> Void
    var onBalanceErrorReport: () -> Void
    var onTransactionTap: (String) -> Void
    var onSeeAllTap: () -> Void
    var onRefresh: () -> Void
    var onRequestCardAction: (String, String) -> Void
    var onRegistrationBadgeTap: () -> Void

    var body: some View {
        HomeGetStartedView(
            userName: viewModel.userName,
            userHandle: viewModel.userHandle,
            balanceAmount: viewModel.balanceAmount,
            transactions: viewModel.transactions,
            pendingTransactions: viewModel.pendingTransactions,
            userHasFunded: viewModel.userHasFunded,
            hasUnviewedStory: viewModel.hasUnviewedStory,
            hasUnreadNotifications: viewModel.hasUnreadNotifications,
            registrationState: viewModel.registrationState,
            balanceError: viewModel.balanceError,
            showInviteCard: viewModel.showInviteCard,
            isLoading: viewModel.isRefreshing,
            isInitialLoad: viewModel.isInitialLoad,
            isPullRefreshing: viewModel.isPullRefreshing,
            latestRequest: viewModel.latestRequest,
            onRequestCardAction: onRequestCardAction,
            onScanTap: onScanTap,
            onNotificationTap: onNotificationTap,
            onAvatarTap: onAvatarTap,
            onDepositTap: onDepositTap,
            onSendTap: onSendTap,
            onReceiveTap: onReceiveTap,
            onInviteTap: onInviteTap,
            onInviteDismiss: onInviteDismiss,
            onBalanceErrorClose: onBalanceErrorClose,
            onBalanceErrorReport: onBalanceErrorReport,
            onTransactionTap: onTransactionTap,
            onSeeAllTap: onSeeAllTap,
            onRefresh: onRefresh,
            onRegistrationBadgeTap: onRegistrationBadgeTap,
            // Closure provider so `.refreshable` reads the latest value
            // (set via the `isRefreshing` Prop) on every poll. Capturing
            // `viewModel.isRefreshing` directly would freeze the value at
            // closure-creation time and prevent the spinner from
            // dismissing when the RN side completes the reload.
            isRefreshingProvider: { [viewModel] in viewModel.isRefreshing }
        )
    }
}

public final class NativeHomeExpoView: ExpoView {
    private var hostingController: UIHostingController<NativeHomeContentView>?
    let viewModel = HomeViewModel()

    let onScanTap = EventDispatcher()
    let onNotificationTap = EventDispatcher()
    let onAvatarTap = EventDispatcher()
    let onDepositTap = EventDispatcher()
    let onSendTap = EventDispatcher()
    let onReceiveTap = EventDispatcher()
    let onInviteTap = EventDispatcher()
    let onInviteDismiss = EventDispatcher()
    let onBalanceErrorClose = EventDispatcher()
    let onBalanceErrorReport = EventDispatcher()
    let onTransactionTap = EventDispatcher()
    let onTransactionAction = EventDispatcher()
    let onSeeAllTap = EventDispatcher()
    let onRefresh = EventDispatcher()
    let onRequestCardAction = EventDispatcher()
    let onRegistrationBadgeTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = NativeHomeContentView(
                viewModel: viewModel,
                onScanTap: { [weak self] in self?.onScanTap() },
                onNotificationTap: { [weak self] in self?.onNotificationTap() },
                onAvatarTap: { [weak self] in self?.onAvatarTap() },
                onDepositTap: { [weak self] in self?.onDepositTap() },
                onSendTap: { [weak self] in self?.onSendTap() },
                onReceiveTap: { [weak self] in self?.onReceiveTap() },
                onInviteTap: { [weak self] in self?.onInviteTap() },
                onInviteDismiss: { [weak self] in self?.onInviteDismiss() },
                onBalanceErrorClose: { [weak self] in self?.onBalanceErrorClose() },
                onBalanceErrorReport: { [weak self] in self?.onBalanceErrorReport() },
                onTransactionTap: { [weak self] id in self?.onTransactionTap(["id": id]) },
                onSeeAllTap: { [weak self] in self?.onSeeAllTap() },
                onRefresh: { [weak self] in self?.onRefresh() },
                onRequestCardAction: { [weak self] id, action in self?.onRequestCardAction(["id": id, "action": action]) },
                onRegistrationBadgeTap: { [weak self] in self?.onRegistrationBadgeTap() }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
            addSubview(hc.view)
            hc.view.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                hc.view.topAnchor.constraint(equalTo: topAnchor),
                hc.view.bottomAnchor.constraint(equalTo: bottomAnchor),
                hc.view.leadingAnchor.constraint(equalTo: leadingAnchor),
                hc.view.trailingAnchor.constraint(equalTo: trailingAnchor),
            ])
            hostingController = hc

            if let parentVC = self.parentViewController {
                parentVC.addChild(hc)
                hc.didMove(toParent: parentVC)
            }
        }
    }
}
