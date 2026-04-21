import ExpoModulesCore

public class NativeWalletHistoryModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeWalletHistory")

        View(NativeWalletHistoryExpoView.self) {
            Events(
                "onDepositAgainTap",
                "onWithdrawTap",
                "onWithdrawToNewAddressTap",
                "onRetryFinalizationTap",
                "onOpenExplorer",
                "onBack"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("withdrawEnabled") { (view, enabled: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.withdrawEnabled = enabled ?? true
                }
            }

            Prop("walletName") { (view, name: String?) in
                DispatchQueue.main.async {
                    view.viewModel.walletName = name ?? ""
                }
            }

            Prop("walletAddress") { (view, address: String?) in
                DispatchQueue.main.async {
                    view.viewModel.walletAddress = address ?? ""
                }
            }

            Prop("walletImageUrl") { (view, url: String?) in
                DispatchQueue.main.async {
                    view.viewModel.walletImageUrl = url
                }
            }

            Prop("transactions") { (view, transactions: [[String: Any]]?) in
                let parsed = (transactions ?? []).compactMap(walletHistoryTxFromDict)
                DispatchQueue.main.async {
                    view.viewModel.transactions = parsed
                }
            }
        }
    }
}
