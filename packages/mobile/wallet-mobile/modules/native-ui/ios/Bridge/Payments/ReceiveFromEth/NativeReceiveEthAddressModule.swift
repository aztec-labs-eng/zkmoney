import ExpoModulesCore

public class NativeReceiveEthAddressModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeReceiveEthAddress")

        View(NativeReceiveEthAddressExpoView.self) {
            Events(
                "onCopyTap",
                "onRefreshTap",
                "onShareTap",
                "onConnectWalletTap",
                "onHelpTap",
                "onBack"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("depositAddress") { (view, address: String?) in
                DispatchQueue.main.async {
                    view.viewModel.depositAddress = address ?? ""
                }
            }

            Prop("tokenSymbol") { (view, symbol: String?) in
                DispatchQueue.main.async {
                    view.viewModel.tokenSymbol = symbol ?? "BOLD"
                }
            }

            Prop("networkName") { (view, name: String?) in
                DispatchQueue.main.async {
                    view.viewModel.networkName = name ?? "Ethereum"
                }
            }

            Prop("isGenerating") { (view, generating: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.isGenerating = generating ?? false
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
