import ExpoModulesCore

public class NativeRequestPayModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeRequestPay")

        View(NativeRequestPayExpoView.self) {
            Events("onBack", "onSendTap", "onDeclineTap", "onCancelSending", "onRetry", "onFinished")

            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }
            Prop("step") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.step = value ?? "review" }
            }
            Prop("requesterTag") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.requesterTag = value ?? "" }
            }
            Prop("amountLabel") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.amountLabel = value ?? "" }
            }
            Prop("dateLabel") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.dateLabel = value ?? "" }
            }
            Prop("note") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.note = value ?? "" }
            }
            Prop("expiryLabel") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.expiryLabel = value ?? "" }
            }
            Prop("errorMessage") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.errorMessage = value ?? "" }
            }
            Prop("signing") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.signing = value ?? false }
            }
        }
    }
}
