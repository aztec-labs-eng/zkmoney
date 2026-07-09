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
                    view.viewModel.currency = currency ?? "USDC"
                }
            }

            Prop("depositFeeUsd") { (view, fee: Double?) in
                DispatchQueue.main.async {
                    view.viewModel.depositFeeUsd = fee ?? 0.25
                }
            }

            Prop("txStatus") { (view, status: String?) in
                DispatchQueue.main.async {
                    view.viewModel.txStatus = status ?? "idle"
                }
            }
        }
    }
}
