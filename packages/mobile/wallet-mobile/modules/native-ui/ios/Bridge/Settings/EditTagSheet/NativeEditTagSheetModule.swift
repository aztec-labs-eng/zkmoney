import ExpoModulesCore

public class NativeEditTagSheetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeEditTagSheet")

        View(NativeEditTagSheetExpoView.self) {
            Events("onDismiss", "onSubmit")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("initialTag") { (view, initialTag: String?) in
                DispatchQueue.main.async {
                    view.viewModel.setInitialTag(initialTag ?? "")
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
