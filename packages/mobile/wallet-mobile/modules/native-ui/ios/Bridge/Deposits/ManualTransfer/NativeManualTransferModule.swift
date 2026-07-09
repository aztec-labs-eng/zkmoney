import ExpoModulesCore

public class NativeManualTransferModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeManualTransfer")

        View(NativeManualTransferExpoView.self) {
            Events(
                "onCopyTap",
                "onShareTap",
                "onRefreshTap",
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

            Prop("tokenLogoUrl") { (view, url: String?) in
                DispatchQueue.main.async {
                    view.viewModel.tokenLogoUrl = url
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

            Prop("qrPayload") { (view, payload: String?) in
                DispatchQueue.main.async {
                    view.viewModel.qrPayload = payload ?? ""
                }
            }

            Prop("validityNote") { (view, note: String?) in
                DispatchQueue.main.async {
                    view.viewModel.validityNote = note ?? ""
                }
            }
        }
    }
}
