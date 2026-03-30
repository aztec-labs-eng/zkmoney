import ExpoModulesCore

public class NativeNewPaymentModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeNewPayment")

        View(NativeNewPaymentExpoView.self) {
            Events(
                "onBack",
                "onContactTap",
                "onNewContactTap",
                "onGoToContactsTap",
                "onPaymentMethodTap",
                "onDepositTap"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }
        }
    }
}
