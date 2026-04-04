import ExpoModulesCore

public class NativeDepositConfirmationModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeDepositConfirmation")

        View(NativeDepositConfirmationExpoView.self) {
            Events(
                "onDepositAgainTap",
                "onDoneTap",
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

            Prop("amount") { (view, amount: String?) in
                DispatchQueue.main.async {
                    view.viewModel.amount = amount ?? "0"
                }
            }

            Prop("currency") { (view, currency: String?) in
                DispatchQueue.main.async {
                    view.viewModel.currency = currency ?? "ETH"
                }
            }

            Prop("txStatus") { (view, status: String?) in
                DispatchQueue.main.async {
                    view.viewModel.txStatus = status ?? "pending"
                }
            }

            Prop("txError") { (view, error: String?) in
                DispatchQueue.main.async {
                    view.viewModel.txError = error
                }
            }
        }
    }
}
