import ExpoModulesCore

public class NativeHomeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeHome")

        View(NativeHomeExpoView.self) {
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
                "onTransactionAction",
                "onSeeAllTap",
                "onRefresh"
            )

            Prop("userName") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.userName = value ?? "" }
            }

            Prop("userHandle") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.userHandle = value ?? "" }
            }

            Prop("balanceAmount") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.balanceAmount = value ?? "$0.00" }
            }

            Prop("userHasFunded") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.userHasFunded = value ?? false }
            }

            Prop("hasUnviewedStory") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.hasUnviewedStory = value ?? false }
            }

            Prop("hasUnreadNotifications") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.hasUnreadNotifications = value ?? false }
            }

            Prop("showInviteCard") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.showInviteCard = value ?? true }
            }

            Prop("balanceError") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.balanceError = value }
            }

            Prop("transactions") { (view, json: String?) in
                let parsed = NativeHomeTransactionMapper.decode(json, onAction: { [weak view] id, actionId in
                    view?.onTransactionAction(["id": id, "actionId": actionId])
                })
                DispatchQueue.main.async { view.viewModel.transactions = parsed }
            }

            Prop("pendingTransactions") { (view, json: String?) in
                let parsed = NativeHomeTransactionMapper.decode(json, onAction: { [weak view] id, actionId in
                    view?.onTransactionAction(["id": id, "actionId": actionId])
                })
                DispatchQueue.main.async { view.viewModel.pendingTransactions = parsed }
            }

            Prop("isRefreshing") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.isRefreshing = value ?? false }
            }

            Prop("isInitialLoad") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.isInitialLoad = value ?? false }
            }
        }
    }
}
