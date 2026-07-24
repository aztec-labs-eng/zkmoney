import ExpoModulesCore

// STAGED, UNVERIFIED (needs an Xcode build). Registers the migration toast view
// + its props/events. Registered in expo-module.config.json.
public class NativeMigrationToastModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeMigrationToast")

        View(NativeMigrationToastExpoView.self) {
            Events("onContinue")

            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }
            Prop("state") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.state = value ?? "working" }
            }
            Prop("label") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.label = value ?? "" }
            }
            Prop("detail") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.detail = value ?? "" }
            }
        }
    }
}
