import ExpoModulesCore

public class NativeAddFundsSheetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeAddFundsSheet")

        View(NativeAddFundsSheetExpoView.self) {
            Events("onDismiss", "onSelectZkUser", "onConnectWalletTap", "onSelectPaymentLink")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }
        }
    }
}
