import ExpoModulesCore

public class NativeWalletDetailModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeWalletDetail")

        View(NativeWalletDetailExpoView.self) {
            Events(
                "onAddFundsTap",
                "onAmountChipTap",
                "onBack"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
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

            Prop("recipientName") { (view, name: String?) in
                DispatchQueue.main.async {
                    view.viewModel.recipientName = name ?? "You"
                }
            }

            Prop("recipientHandle") { (view, handle: String?) in
                DispatchQueue.main.async {
                    view.viewModel.recipientHandle = handle ?? ""
                }
            }

            Prop("balance") { (view, balance: String?) in
                DispatchQueue.main.async {
                    view.viewModel.balance = balance ?? ""
                }
            }

            Prop("balanceLoading") { (view, loading: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.balanceLoading = loading ?? false
                }
            }

            Prop("currency") { (view, currency: String?) in
                DispatchQueue.main.async {
                    view.viewModel.currency = currency ?? "BOLD"
                }
            }

            Prop("txStatus") { (view, status: String?) in
                DispatchQueue.main.async {
                    view.viewModel.txStatus = status ?? "idle"
                }
            }

            Prop("depositFee") { (view, fee: String?) in
                DispatchQueue.main.async {
                    view.viewModel.depositFee = fee ?? ""
                }
            }

            Prop("feeReady") { (view, ready: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.feeReady = ready ?? false
                }
            }
        }
    }
}
