import ExpoModulesCore

// STAGED, UNVERIFIED (needs an Xcode build). Registers the migration prompt view
// + its props/events. Add "NativeMigrationPromptModule" to expo-module.config.json.
public class NativeMigrationPromptModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeMigrationPrompt")

        View(NativeMigrationPromptExpoView.self) {
            Events("onStart", "onRetry", "onDismiss")

            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }
            Prop("phase") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.phase = value ?? "idle" }
            }
            Prop("amount") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.amount = value ?? "" }
            }
            Prop("operationCount") { (view, value: Int?) in
                DispatchQueue.main.async { view.viewModel.operationCount = value ?? 0 }
            }
            Prop("plannedOperations") { (view, value: Int?) in
                DispatchQueue.main.async { view.viewModel.plannedOperations = value ?? 0 }
            }
            Prop("residualCount") { (view, value: Int?) in
                DispatchQueue.main.async { view.viewModel.residualCount = value ?? 0 }
            }
            Prop("errorMessage") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.errorMessage = value ?? "" }
            }
        }
    }
}
