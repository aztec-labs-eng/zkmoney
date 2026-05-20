import ExpoModulesCore

public class NativePaymentLinkIntroSheetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativePaymentLinkIntroSheet")

        View(NativePaymentLinkIntroSheetExpoView.self) {
            Events("onDismiss", "onSendPayment")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }
        }
    }
}
