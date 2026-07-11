import ExpoModulesCore

public class NativeReceiveEthAmountModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeReceiveEthAmount")

        View(NativeReceiveEthAmountExpoView.self) {
            Events(
                "onSendMoney",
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

            Prop("balance") { (view, balance: String?) in
                DispatchQueue.main.async {
                    view.viewModel.balance = balance ?? ""
                }
            }

            Prop("currency") { (view, currency: String?) in
                DispatchQueue.main.async {
                    view.viewModel.currency = currency ?? "USDC"
                }
            }

            Prop("networkName") { (view, name: String?) in
                DispatchQueue.main.async {
                    view.viewModel.networkName = name ?? "Ethereum (ERC20)"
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
