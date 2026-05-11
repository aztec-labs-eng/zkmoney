import ExpoModulesCore
import SwiftUI

final class HomeViewModel: ObservableObject {
    @Published var userName: String = ""
    @Published var userHandle: String = ""
    @Published var balanceAmount: String = "$0.00"
    @Published var userHasFunded: Bool = false
    @Published var hasUnviewedStory: Bool = false
    @Published var hasUnreadNotifications: Bool = false
    @Published var showInviteCard: Bool = true
    @Published var balanceError: String? = nil
    @Published var transactions: [HomeTransaction] = []
    @Published var pendingTransactions: [HomeTransaction] = []
}

struct NativeHomeContentView: View {
    @ObservedObject var viewModel: HomeViewModel
    var onScanTap: () -> Void
    var onNotificationTap: () -> Void
    var onAvatarTap: () -> Void
    var onDepositTap: () -> Void
    var onSendTap: () -> Void
    var onReceiveTap: () -> Void
    var onMoreTap: () -> Void
    var onInviteTap: () -> Void
    var onInviteDismiss: () -> Void
    var onBalanceErrorClose: () -> Void
    var onBalanceErrorReport: () -> Void
    var onTransactionTap: (String) -> Void
    var onSeeAllTap: () -> Void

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
            balanceError: viewModel.balanceError,
            showInviteCard: viewModel.showInviteCard,
            onScanTap: onScanTap,
            onNotificationTap: onNotificationTap,
            onAvatarTap: onAvatarTap,
            onDepositTap: onDepositTap,
            onSendTap: onSendTap,
            onReceiveTap: onReceiveTap,
            onMoreTap: onMoreTap,
            onInviteTap: onInviteTap,
            onInviteDismiss: onInviteDismiss,
            onBalanceErrorClose: onBalanceErrorClose,
            onBalanceErrorReport: onBalanceErrorReport,
            onTransactionTap: onTransactionTap,
            onSeeAllTap: onSeeAllTap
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
    let onMoreTap = EventDispatcher()
    let onInviteTap = EventDispatcher()
    let onInviteDismiss = EventDispatcher()
    let onBalanceErrorClose = EventDispatcher()
    let onBalanceErrorReport = EventDispatcher()
    let onTransactionTap = EventDispatcher()
    let onSeeAllTap = EventDispatcher()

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
                onMoreTap: { [weak self] in self?.onMoreTap() },
                onInviteTap: { [weak self] in self?.onInviteTap() },
                onInviteDismiss: { [weak self] in self?.onInviteDismiss() },
                onBalanceErrorClose: { [weak self] in self?.onBalanceErrorClose() },
                onBalanceErrorReport: { [weak self] in self?.onBalanceErrorReport() },
                onTransactionTap: { [weak self] id in self?.onTransactionTap(["id": id]) },
                onSeeAllTap: { [weak self] in self?.onSeeAllTap() }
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
