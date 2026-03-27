import ExpoModulesCore

public class NativeAccountCreationModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeAccountCreation")

        View(NativeAccountCreationExpoView.self) {
            Events("onCreateTap")

            Prop("isCreating") { (view, value: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.isCreating = value ?? false
                }
            }

            Prop("status") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.status = value ?? ""
                }
            }

            Prop("progress") { (view, value: Double?) in
                DispatchQueue.main.async {
                    view.viewModel.progress = value ?? 0
                }
            }

            Prop("error") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.error = value ?? ""
                }
            }
        }
    }
}
