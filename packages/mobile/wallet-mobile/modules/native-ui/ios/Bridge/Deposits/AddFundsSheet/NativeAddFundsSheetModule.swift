import ExpoModulesCore

public class NativeAddFundsSheetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeAddFundsSheet")

        View(NativeAddFundsSheetExpoView.self) {
            Events("onDismiss", "onConnectWalletTap", "onFaucetTap")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("showFaucet") { (view, showFaucet: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.showFaucet = showFaucet ?? false
                }
            }
        }
    }
}
