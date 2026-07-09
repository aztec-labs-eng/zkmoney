import ExpoModulesCore

public class NativeReceiveEthAddressModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeReceiveEthAddress")

        View(NativeReceiveEthAddressExpoView.self) {
            Events(
                "onCopyTap",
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
                    view.viewModel.tokenSymbol = symbol ?? "USDC"
                }
            }

            Prop("networkName") { (view, name: String?) in
                DispatchQueue.main.async {
                    view.viewModel.networkName = name ?? "Ethereum (ERC20)"
                }
            }

            Prop("depositFeeUsd") { (view, fee: Double?) in
                DispatchQueue.main.async {
                    view.viewModel.depositFeeUsd = fee ?? 0.25
                }
            }

            Prop("isGenerating") { (view, generating: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.isGenerating = generating ?? false
                }
            }
        }
    }
}
