import ExpoModulesCore

public class NativeTransactionToastModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeTransactionToast")

        View(NativeTransactionToastExpoView.self) {
            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }
            Prop("status") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.status = value ?? "loading" }
            }
            Prop("message") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.message = value ?? "" }
            }
        }
    }
}
