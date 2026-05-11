import ExpoModulesCore

public class NativeOnchainTransferSheetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeOnchainTransferSheet")

        View(NativeOnchainTransferSheetExpoView.self) {
            Events("onDismiss", "onDepositTap", "onWithdrawTap")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }
        }
    }
}
