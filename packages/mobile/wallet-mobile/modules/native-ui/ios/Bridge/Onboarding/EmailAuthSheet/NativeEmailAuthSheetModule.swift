import ExpoModulesCore

public class NativeEmailAuthSheetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeEmailAuthSheet")

        View(NativeEmailAuthSheetExpoView.self) {
            Events("onDismiss", "onSubmit")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("initialEmail") { (view, initialEmail: String?) in
                DispatchQueue.main.async {
                    view.viewModel.setInitialEmail(initialEmail ?? "")
                }
            }

            Prop("isSubmitting") { (view, isSubmitting: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.isSubmitting = isSubmitting ?? false
                }
            }

            Prop("errorMessage") { (view, errorMessage: String?) in
                DispatchQueue.main.async {
                    view.viewModel.errorMessage = errorMessage ?? ""
                }
            }
        }
    }
}
